# Safari: saving an API key stays on "Checking key…" forever

Branch `fix/safari-api-host-permissions`. Not pushed or merged. Sibling of
`safari-api-host-permissions.md` (site access, cookies) and
`ext-encrypt-keys.md` (how keys are encrypted).

## What was seen (Safari 27.2, macOS 27, build from fix/bug-audit @ 17d6a83)

1. A valid ElevenLabs key, Save: "Checking key…" never went away. An invalid
   key failed within a second, so the key check (a fetch) works.
2. In the worker console, `indexedDB.open('tokenomics-secrets', 1)` succeeded
   in 1 ms and the `keys` store existed, so the save had got as far as opening
   the database.
3. A pasted snippet starting with `await crypto.subtle.generateKey(...)`,
   then IndexedDB work, then a `setTimeout` log: nothing ever printed.
4. After that the console stopped taking input and the toolbar popup
   wouldn't open until the extension was toggled off and on.
5. **Reproduced in a second Safari profile** ("Personal": its own copy of
   the extension, fresh consent, fresh worker, key path never used before).
   Save stayed on "Checking key…" again. In the same profile ElevenLabs
   reads fine from the signed-in session with api.us.elevenlabs.io still at
   "Ask", so fetch and messaging work in that worker. The hang is in the
   save path after the key check: IndexedDB load, generateKey, IndexedDB put
   of a CryptoKey, encrypt. **Confirmed product bug**, not one stuck worker.
   Which call hangs is not known yet (the self-test names it).

## Confirmed: a CryptoKey put deadlocks Safari's extension service worker (2026-12-06)

Safari 27.2 (WebKit 22625.2.8.11.9), macOS 27.2.1 (26B131). The self-test
page (build 0da9636) ran live:

- Every `page.crypto.*` check passed in 0–2 ms; page IndexedDB string
  put/get/delete, `storage.local` and `storage.session` passed.
- Then the page went blank and the tab title stayed "Tokenomics self-test:
  running". The whole extension process froze when the CryptoKey checks began
  (the worker's ran first).
- `sample` of the frozen extension WebContent process: its **main thread**
  (`com.apple.main-thread`) is running the service worker's event loop
  (`WorkerMainRunLoop`) and is parked, 858 of 858 samples, inside
  `WorkerGlobalScope::serializeAndWrapCryptoKey` on a `BinarySemaphore`.
  Safari's UI process showed nothing waiting on crypto or the keychain.

So in Safari's extension process the service worker runs on the main thread.
`WorkerGlobalScope::serializeAndWrapCryptoKey` posts the wrap to the main
thread and blocks the calling thread until it's done; the calling thread *is*
the main thread, so the task never runs: a self-deadlock. No JavaScript
timeout can fire, and the popup and options page (same process) freeze too,
until the extension is turned off and on. Reading a CryptoKey back
(`unwrapCryptoKey`) takes the same route.

The earlier "leading hypothesis" below (waiting on the UI process) was close
but wrong about where it waits: the IPC is never even sent.

Trimmed main-thread stack (offsets and addresses removed; full sample kept
outside the repo):

```
858 Thread_40574409   DispatchQueue_1: com.apple.main-thread  (serial)
  start (dyld) → WebKit::XPCServiceMain → xpc_main → -[NSRunLoop run] → __CFRunLoopRun
  WTF::RunLoop::performWork(void*)  (JavaScriptCore)
  WebCore::WorkerMainRunLoop::postTaskForMode(...)::$_0 … call()  (WebCore)
  WebCore::EventLoop::run(JSC::VM&, std::optional<WTF::ApproximateTime>)
  WebCore::IDBOpenDBRequest::dispatchEvent(WebCore::Event&)
  WebCore::IDBRequest::dispatchEvent(WebCore::Event&)
  WebCore::EventTarget::fireEventListeners(...)
  WebCore::JSEventListener::handleEvent(...)
  WebCore::MicrotaskQueue::performMicrotaskCheckpoint(JSC::VM&)
  JSC::runInternalMicrotask(...)
  ??? ×5  (JIT code)
  WebCore::jsIDBObjectStorePrototypeFunction_put(...)
  WebCore::IDBObjectStore::put(...)
  WebCore::IDBObjectStore::putOrAdd(...)
  WebCore::SerializedScriptValue::create(...)
  WebCore::CloneSerializer::serialize(JSC::JSValue)
  WebCore::CloneSerializer::dumpDerivedTerminal(...)
  WebCore::serializeAndWrapCryptoKey(JSC::JSGlobalObject*, WebCore::CryptoKeyData&&)
  WebCore::WorkerGlobalScope::serializeAndWrapCryptoKey(WebCore::CryptoKeyData&&)
  WebCore::waitWithSTWParticipation(WTF::BinarySemaphore&, JSC::VM&)
  WTF::BinarySemaphore::waitUntil(...)
  WTF::ParkingLot::parkConditionallyImpl(...)
  _pthread_cond_wait → __psynch_cvwait
```

**Consequence on the code before this change:** a Safari user who saves an
API key, or an existing user whose plaintext key `migrateSecrets` encrypts at
background start, froze the extension for good. That can't ship; see "What
changed" (items 3–6).

## WebKit bug report draft (ready to file)

**Title:** Safari Web Extension service worker deadlocks the extension
process on IDBObjectStore.put() of a CryptoKey

**Component:** WebKit Extensions / Service Workers (also Web Crypto,
IndexedDB)

**Versions:** Safari 27.2 (WebKit 22625.2.8.11.9), macOS 27.2.1 (26B131).
Mac, Apple silicon.

**Steps to reproduce** (minimal extension; wrap with
`xcrun safari-web-extension-converter` and run the app):

`manifest.json`
```json
{
  "manifest_version": 3,
  "name": "CryptoKey IDB repro",
  "version": "1",
  "background": { "service_worker": "sw.js" },
  "action": { "default_popup": "popup.html" }
}
```

`sw.js`
```js
const open = () => new Promise((resolve, reject) => {
  const req = indexedDB.open('repro', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('s');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
setTimeout(() => console.log('timer fired'), 3000);
(async () => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  console.log('key generated');
  const db = await open();
  db.transaction('s', 'readwrite').objectStore('s').put(key, 'k'); // never returns
  console.log('put returned');
})();
```

`popup.html`: any page, e.g. `<p>hello</p>`.

1. Enable the extension in Safari › Settings › Extensions.
2. Open the service worker's Web Inspector (Develop menu) or watch Console.
3. Click the toolbar button.

**Expected:** "key generated", "put returned", "timer fired"; the key is
stored (as it is from an extension page, and in Chrome's extension service
worker).

**Actual:** "key generated" only. The worker never logs again, the timer
never fires, the inspector stops evaluating, and the popup doesn't open.
The extension stays frozen until it is turned off and on in Safari ›
Settings. A `sample` of the extension's WebContent process shows its main
thread running the worker's `WorkerMainRunLoop` and parked in
`WorkerGlobalScope::serializeAndWrapCryptoKey` →
`waitWithSTWParticipation(BinarySemaphore&)` (stack below). The wrap task it
waits for is posted to that same main thread, so it can never run.

**Stack:** (paste the trimmed stack from the section above)

**Notes:** Extension pages (popup, options, a non-persistent background page)
take `Document::serializeAndWrapCryptoKey` and don't block their own
thread this way. Not checked: a regular website's service worker, which
normally has its own thread. Likely related to the worker-wrap path added for
[bug 183167](https://bugs.webkit.org/show_bug.cgi?id=183167) (276088@main,
276197@main) combined with extension service workers running on the main
thread. Workaround: background page (`"background": {"scripts": [...],
"persistent": false}`), or never store a CryptoKey from the worker.

## What WebKit's source says (main, fetched 2026-12-06; written before the sample)

No public report of `crypto.subtle` never settling in a Safari service worker
or extension worker turned up (WebKit Bugzilla quick search for CryptoKey /
IndexedDB / wrapCryptoKey / worker crypto; Stack Overflow API search). Apple's
forum search wasn't reachable from here. So the following is from source, not
from a known bug.

- **`generateKey` for AES-GCM can't stall on its own.**
  `CryptoAlgorithmAESGCM::generateKey` makes the key and calls the callback
  synchronously; there is no queue or IPC in it. If it "never settled", the
  worker's thread wasn't running JavaScript. `encrypt`, `decrypt` and `digest`
  run on a work queue and post the result back to the worker's thread, so
  they also need that thread to be free.
- **Putting a CryptoKey into IndexedDB from a worker blocks the worker's
  thread.** Serializing a CryptoKey calls
  `WorkerGlobalScope::serializeAndWrapCryptoKey`, which posts a task to the
  web process's main thread and waits on a `BinarySemaphore` (inside a
  `VMBlockingScope`). On the main thread, `ServiceWorkerThreadProxy::postTaskToLoader`
  → `Document::serializeAndWrapCryptoKey` → `WebCryptoClient`, which for a
  service worker (created without a page identifier in
  `WebSWContextManagerConnection`) sends a **synchronous** IPC,
  `WebProcessProxy::SerializeAndWrapCryptoKey`, to Safari's UI process. There,
  `getWebCryptoMasterKey` asks the website data store's delegate for a master
  key and otherwise reads or creates the keychain item
  `com.apple.WebKit.WebCrypto.master+<bundle id>` (`SecItemCopyMatching` /
  `SecItemAdd`). Reading a CryptoKey back (`unwrapCryptoKey`) takes the same
  route. This path was added for workers by the fix for
  [WebKit bug 183167](https://bugs.webkit.org/show_bug.cgi?id=183167)
  (276088@main, 276197@main, March 2024; "Adding wrap/unwrapCryptoKey to
  ServiceWorker").
- If any link in that chain doesn't answer, the worker's thread waits forever
  (no JavaScript runs, so no timer fires and the console can't evaluate) and
  the web process's main thread sits in a synchronous IPC. Extension pages
  (popup, options) share that web process (`relatedWebView` in
  `WebExtensionContext::webViewConfiguration`). That matches symptoms 3 and 4,
  **if** the pasted snippet reached its IndexedDB `put` of the key before the
  `setTimeout` line. It also fits symptom 1: the save does load → generateKey
  → put(CryptoKey).
- WebKit stops an unresponsive or idle worker and starts a fresh one later,
  which would explain why `indexedDB.open` worked in step 2 after the hung
  save.
- **Leading hypothesis, unverified:** the hang is the CryptoKey put/get in
  IndexedDB (the key-wrapping round trip to Safari's UI process), not
  `generateKey`. The self-test page (below) separates the two.
- **Pages take a different route.** A page's `WebCryptoClient` has a page
  identifier, so it calls `WebPageProxy::SerializeAndWrapCryptoKey`: the data
  store delegate first, then the navigation delegate's
  `legacyWebCryptoMasterKey`, not the keychain item directly. It is still a
  synchronous IPC from the page's main thread. A background page might
  therefore work where the worker hangs, or hang the same way. Unknown until
  measured; the self-test's `page.idb.cryptoKey.*` lines measure exactly
  this. A side effect: a key stored by the worker may not unwrap in a page
  (different master-key source). The extension already treats that as "no
  key saved" and asks again.

Sources (all fetched 2026-12-06, github.com/WebKit/WebKit, main):
`Source/WebCore/workers/WorkerGlobalScope.cpp` (serializeAndWrapCryptoKey,
unwrapCryptoKey), `Source/WebCore/workers/service/context/ServiceWorkerThreadProxy.cpp`
(postTaskToLoader), `Source/WebCore/dom/Document.cpp`,
`Source/WebKit/WebProcess/WebCoreSupport/WebCryptoClient.cpp`,
`Source/WebKit/WebProcess/Storage/WebSWContextManagerConnection.cpp`
(`WebCryptoClient` without page id), `Source/WebKit/UIProcess/WebProcessProxy.messages.in`
and `WebPageProxy.messages.in` (both `Synchronous`),
`Source/WebKit/UIProcess/WebProcessProxy.cpp` and `WebPageProxy.cpp`
(getWebCryptoMasterKey), `Source/WebCore/crypto/cocoa/SerializedCryptoKeyWrapCocoa.mm`
(keychain master key), `Source/WebCore/crypto/algorithms/CryptoAlgorithmAESGCM.cpp`,
`Source/WebCore/crypto/SubtleCrypto.cpp`. Bugzilla REST for 183167 (comments
and commits). Safari 27.2 may differ from main.

## Background page instead of service worker (evaluation; now built, see "What changed" 3)

From WebKit source (`UIProcess/Extensions/WebExtension.cpp`,
`Cocoa/WebExtensionContextCocoa.mm`, `WebExtensionContext.cpp`) and Apple's
docs.

| Problem | Background page would… | Why |
|---|---|---|
| (1) New grant needs a worker restart before CORS is skipped | Very likely fix it | `updateCORSDisablingPatternsOnAllExtensionPages` updates every web view with the extension's base URL, which includes the background web view. A worker copies the patterns once at start. |
| (2a) Cross-site cookie blocking (ITP) | Likely fix it | The background web view uses `webViewConfiguration`, which sets `_shouldRelaxThirdPartyCookieBlocking = YES`, and a page keeps its real page ID, which is what the network process checks. |
| (2b) `SameSite=Lax/Strict` session cookies | Not fix it | A request from `safari-web-extension://` to claude.ai is still cross-site (`Document::isSameSiteForCookies`); no extension exception was found. Which providers use Lax cookies is unknown until measured (the self-test's `page.fetch.*` lines show it). |
| (3) Key storage hang | Unknown | Different master-key route (see above), still a synchronous IPC. |

Costs and compatibility:

- **Allowed in MV3 on Safari.** Apple: "Your background page must be
  nonpersistent or you must declare your background script as a service
  worker if you're using manifest version 3"
  ([Optimizing your web extension for Safari](https://developer.apple.com/documentation/safariservices/optimizing-your-web-extension-for-safari)).
  WebKit accepts `background.scripts` in MV3 and only errors on
  `persistent: true`. MDN browser-compat-data: `background.scripts` Safari 14,
  "Manifest V2 or later". If both `scripts` and `service_worker` are present,
  WebKit picks `scripts` unless `preferred_environment` (Safari 18+) says
  otherwise. No App Review rule against it was found; none for it either.
- **Lifetime is the same.** Non-persistent background content (page or
  worker) unloads after 30 s idle (`scheduleBackgroundContentToUnload`), kept
  alive by pending message replies (up to 5 min), open ports, permission
  prompts, or an attached inspector. Events (alarms, messages,
  `permissions.onAdded`) load it again.
- **APIs:** alarms, `storage.session`, `scripting`, `runtime.onMessage`,
  native messaging are all extension-context APIs and work the same from a
  page. `background.ts` uses no worker-only globals (no `self`,
  `importScripts`, `clients`, `registration`, `skipWaiting`), and the Safari
  build already bundles it as a classic IIFE, so the manifest change is the
  whole port.
- **Timers:** WebKit turns off hidden-page timer throttling for the
  background web view, so `setTimeout` behaves.
- **Size:** about 30–45 min Claude-built (manifest transform in `build.mjs`
  behind the Safari branch, test update, doc), then a live pass by Rob.
  Chrome/Edge are untouched (they keep `service_worker`).

**Recommendation (before the sample; superseded):** run the self-test first (one Safari session). The page
is an extension page with its own page ID, so its `page.*` lines show what a
background page would get: if `page.idb.cryptoKey.*` and `page.fetch.*` pass
where `worker.*` fails or hangs, switch the Safari build to a background page
(small, reversible). If `page.fetch.*` still shows "signed in: no" for a
provider whose site is signed in, that provider's cookie is SameSite and only
the in-tab read (option B, 2–4 h) helps it. If `page.idb.cryptoKey.*` also
hangs, a background page won't fix key storage either; see "Key storage
alternatives".

## Key storage alternatives (not built)

No well-supported "equally safe" route for the worker was found, so none was
implemented. Options for a decision:

- Store raw key bytes (not a CryptoKey) in IndexedDB and `importKey` them as
  non-extractable on each use. That avoids WebKit's CryptoKey wrap entirely,
  and Chrome already keeps the key's raw bytes in the profile (see
  `ext-encrypt-keys.md`), but on Safari it drops the keychain-wrapped master
  key, so it is weaker there. Needs the owner's call.
- Do the CryptoKey storage in an extension page (options page) and only
  decrypt in the background. Doesn't help if the page route hangs too, and
  the worker would still have to read the key.

## What changed

1. `58c11f9` **Time limits on every key step.**
   - `src/timeout.ts`: `withTimeout(step, ms, work)` rejects with
     `TimeoutError` and aborts a signal at the limit.
   - `src/secrets.ts`: load, generateKey, save, encrypt, decrypt, the probe
     and deleting the key store each get 5 s (`SECRET_STEP_TIMEOUT_MS`). A
     timed-out save aborts its IndexedDB transaction, so it can't commit later
     on top of a key a retry has made and used. Every step settles, so the
     module-level `creating` promise is always cleared: one stall no longer
     blocks every later save, decrypt and poll in that worker.
   - A timeout is a storage error: nothing stored, never plaintext, and the
     options page shows the existing storage-error text. The migration
     deletes and flags a plaintext key it couldn't encrypt in time (same as
     any other encryption failure).
   - Options page: stops waiting after 15 s for status and Remove, 40 s for
     Save (key check plus up to five 5 s steps).
   - Nothing at worker start-up awaits crypto or IndexedDB before the message
     listener: `migrateSecrets` was already fire-and-forget; it is now also
     bounded, so it can't hold the `creating` lock. Readers that call
     `getApiKey` (ElevenLabs, Leonardo polls, token messages, Refresh) now get
     "no key" within ~10 s instead of hanging the Refresh reply.
   - **Limit:** if Safari blocks the worker's thread itself (the semaphore
     above), no JavaScript timer can fire there. Then only the options page's
     own limit helps, and only if its process isn't also blocked.
2. `7b7d2d9` **Self-test page** (below).

3. `03bc5eb` **Safari background is a non-persistent page.**
   `build.mjs`'s Safari manifest transform now writes
   `"background": { "scripts": ["background.js"], "persistent": false }`
   (it used to keep `service_worker` and drop `type`). Chrome and Edge are
   unchanged: `dist/manifest.json` and `dist-store/manifest.json` are
   byte-identical to 0da9636's. The bundle was already a classic IIFE.
   Sources for the form:
   - WebKit `Source/WebKit/UIProcess/Extensions/WebExtension.cpp` (main,
     fetched 2026-12-06), `populateBackgroundPropertiesIfNeeded`: reads
     `scripts`, `page`, `service_worker`, `type`, `persistent`,
     `preferred_environment`; with only `scripts` the environment is
     `Document`; `persistent` defaults to false for MV3, and `true` under
     MV3 records "A `manifest_version` greater-than or equal to `3` must be
     non-persistent." `generatedBackgroundContent` makes
     `_generated_background_page.html` with one `<script src="…">` per entry
     (`type="module"` only when `type: "module"`).
   - Apple, [Optimizing your web extension for Safari](https://developer.apple.com/documentation/safariservices/optimizing-your-web-extension-for-safari):
     "Your background page must be nonpersistent or you must declare your
     background script as a service worker if you're using manifest version 3."
   - MDN browser-compat-data: `background.scripts`, Safari 14.

   **Audit of worker-vs-page differences** (background.ts and everything it
   bundles):
   - No `self`, `ServiceWorkerGlobalScope`, `importScripts`, `clients`,
     `registration`, `skipWaiting` or `waitUntil` anywhere in `src/` outside
     content scripts and tests.
   - No `typeof window` / `typeof document` branches in shared code. The only
     `document` users are page-only modules (`label-mode.ts`, the popup,
     options and self-test pages), none bundled into the background.
     `navigator.platform` is popup/options only.
   - `runtime.onInstalled` / `onStartup`, `alarms` (created and listened to
     the same way), `storage.session` (Safari 16.4+; the `memoryArea`
     fallback still only lives in the background, now a page),
     `permissions.onAdded`, `scripting.registerContentScripts` (idempotent
     via `getRegisteredContentScripts`, runs on every background load as
     before), `runtime.onMessage` (no other extension page registers a
     listener, so nothing else can answer), and `chrome.runtime.sendNativeMessage`
     in `bridge.ts`: all extension-context APIs that WebKit exposes to pages
     too (`sendNativeMessage` is `[MainWorldOnly]`, i.e. any extension page).
   - Timers: WebKit turns off hidden-page timer throttling for the
     background web view.
   - webextension-polyfill picks the same native object in a page as in a
     worker.
   - Lifetime: unchanged (30 s idle unload, woken by alarms, messages and
     `permissions.onAdded`).
   - Bundle format: classic IIFE, as before; `background.js` stays at the
     resources root, so `project.yml` needs no change.
   - The self-test's context check (and the new guard) use
     `src/background-context.ts`.
4. `b23f9ff` **Guard: no CryptoKey storage in a Safari service worker.**
   `refuseCryptoKeysWhen` (secrets.ts) wraps the IndexedDB key store in the
   Safari build. If the background is running as a service worker
   (`ServiceWorkerGlobalScope` exists and the global scope is one), load and
   save fail at once with `KeyStoreBlockedError` (a storage error: nothing
   stored, the options page shows the existing storage-error text), `probe`
   answers false without touching IndexedDB, and deleting the database still
   works. The start-up migration therefore deletes and flags a plaintext key
   (`storage-error`) instead of freezing. Checked on every call, so pages are
   never affected. Chrome and Edge bundles don't include it (esbuild drops
   it). 9 unit tests (`key-store-guard.test.ts`).
5. `ee082ef` **Self-test changes** (diagnostics builds only): order, skip,
   saved progress, `env.context`, "Run self-test" link. See "Self-test page".
6. `e58ab6b` **Self-test lines in the Mac's unified log** (diagnostics
   extension + Debug app builds only). See "Reading the self-test from the
   unified log".

## New user-facing strings

- Options page, Save gave no answer within 40 s (new): "Sorry, saving your key
  is taking too long. Reopen settings to see whether it was saved." (red)
- Reused for a timed-out save (worker answered): "Sorry, your browser
  couldn’t store your API key securely, so we didn’t save it. Please try
  again. If this keeps happening, try restarting your browser."
- Reused for status with no answer within 15 s: "Sorry, we couldn’t check the
  saved key. Reopen settings."
- Reused for Remove with no answer within 15 s: "Could not reach the
  extension. Try again."
- Self-test page only (`--diagnostics` builds, never shipped): title
  "Tokenomics self-test", intro "Checks this browser can run what Tokenomics
  needs, here and in the background. Nothing secret is shown.", buttons "Run
  again" / "Copy report", "Copied." / "Couldn’t copy. Select the text and copy
  it instead.", and the report lines.

- Settings page, `--diagnostics` builds only (new), a link at the top:
  "Run self-test".
- Self-test page (new or changed, diagnostics only): header line
  "Tokenomics self-test, <ISO time>, run <runId>";
  "Previous run stopped after: <last line>" followed by that run's lines;
  `env.context: ok — page; manifest background: scripts` (or
  `service_worker; manifest background: service_worker`);
  `worker.idb.cryptoKey.<generate|put|get|use|delete>: skip — known to freeze a Safari service worker (0 ms)`;
  `…: skip — the background did not report its context (0 ms)`.
- No new strings for normal users: a blocked key save reuses "Sorry, your
  browser couldn’t store your API key securely, so we didn’t save it. Please
  try again. If this keeps happening, try restarting your browser."

## Self-test page

Build: `node build.mjs --safari --diagnostics`, then build and run the
TokenomicsSafari scheme. (`--store --diagnostics` refuses to build. The flag
writes to `dist-safari/` like a normal Safari build, so run
`node build.mjs --safari` again before anything is packaged;
`scripts/distribute-appstore.sh` refuses to run while `dist-safari/diagnostics`
exists. A script phase in `project.yml` copies `dist-safari/diagnostics` into
the appex only when it is present.)

Open: open Tokenomics' settings in Safari (it opens in a tab at
`safari-web-extension://<id>/options/index.html`) and change the end of the
address to `diagnostics/diagnostics.html`. Path inside the extension:
`diagnostics/diagnostics.html`.

It runs on load and on "Run again". Title is "Tokenomics self-test: running",
then "Tokenomics self-test: done". Lines look like
`page.crypto.digest: ok — 32 bytes (1 ms)` and
`worker.idb.cryptoKey.put: timeout — no answer after 5000 ms (5003 ms)`; a
dead background shows `worker: no answer — main checks (TimeoutError)`.

Open it from the "Run self-test" link at the top of Tokenomics' settings
page (diagnostics builds only), or type the address as before.

Order: page main checks, worker main checks (lines are `worker.…` whatever
the background is), then `started: page key-store checks…` and the page's
CryptoKey checks, then the background's CryptoKey checks **only if** its
`env.context` said `page`. If it said `service_worker` (Safari build), each
of `worker.idb.cryptoKey.generate/put/get/use/delete` prints
`skip — known to freeze a Safari service worker`; if the background didn't
answer, `skip — the background did not report its context`. The background
also refuses on its own (same rule), whatever the page asks. Then `finished`.

Freeze evidence: every line is written to `storage.local`
(`tokenomicsSelfTestProgress`) before the next check starts, the
background's lines by the background itself. A run that freezes leaves the
list behind; after the extension is turned off and on, opening the page shows
"Previous run stopped after: <last line>" and that run's lines above the new
run. A run that finishes (or stops with an error) clears it.

A freeze only once: before the CryptoKey checks start, a marker is saved to
`storage.local` and the save awaited (`tokenomicsSelfTestKeyStoreAttempt` for
the background's, `tokenomicsSelfTestPageKeyStoreAttempt` for the page's:
`{ at, runId, finished: false }`); when the checks return (pass, fail,
timeout or error) it becomes `finished: true, ok: <all passed>`. If a run
finds its marker unfinished, the last attempt froze, so it prints
`worker.idb.cryptoKey.put: skip — an earlier attempt never finished (<runId>, <ISO time>) (0 ms)`
(one line per check; `page.…` for the page's), sends them to the unified log
as usual and leaves the marker. A marker that can't be saved also skips them
(`could not save the attempt marker first …`). "Retry key storage check" on
the self-test page clears both markers and starts a run. Automatic runs
repeat the background's CryptoKey checks at most once per background start
(later ones print `skip — already ran since the background started (<runId>, passed|did not pass)`).

Checks (one line per call, so a hang names it): `env.*` (user agent,
version, context kind and manifest background type), `crypto.digest`,
`crypto.generateKey.nonExtractable`, `crypto.generateKey.extractable`,
`crypto.importKey.raw`, `crypto.encrypt`, `crypto.decrypt`, `idb.open`,
`idb.string.put` / `.get` / `.delete`, then last `idb.cryptoKey.generate`,
`idb.cryptoKey.put`, `idb.cryptoKey.get`, `idb.cryptoKey.use`,
`idb.cryptoKey.delete`, `idb.deleteDatabase` (scratch database
`tokenomics-selftest`, never `tokenomics-secrets`), `storage.local` / `storage.session`
(scratch key), `permissions.<origin>` for every provider origin,
`fetch.<provider>` (the readers' session or account endpoint, GET with
cookies; prints only HTTP status, "readable" and signed in yes/no; skipped
without consent; ElevenLabs shows reachability only), `scripting.registered`
(ids and worlds).

## Reading the self-test from the unified log

Diagnostics extension builds (`node build.mjs --safari --diagnostics`) send
every self-test line to the app extension's native handler through the same
`runtime.sendNativeMessage` call the bridge uses. A **Debug** build of the
TokenomicsSafari app (run from Xcode) writes each to the unified log with
`Logger(subsystem: "com.robstout.tokenomics.safari.extension", category: "selftest")`
at `.notice` (persisted) and `privacy: .public`. Release builds don't compile
that path: the message reaches the bridge decoder and gets the usual error
reply, which the extension ignores.

Message shapes (JSON, extension → handler):
- `{ "kind": "diagnostics", "runId": "page-20261206T101530Z-ab12", "seq": 1, "line": "…" }`
- `{ "kind": "diagnostics", "runId": "…", "done": true, "total": 42 }`

Reply: `{ "ok": true }`. Lines are secret-free by design and capped at 500
characters (both sides), one line each. Sends never block or fail the
self-test (2 s limit, errors dropped); only the line before a step that might
freeze (`started: …` and each key-store line) is awaited, so it is in the log
before the freeze.

Run ids:
- `page-<UTC time>-<4 chars>`: started on the self-test page; the page's own
  lines. The background's lines for that run use `<runId>-bg-main` and
  `<runId>-bg-keystore`.
- `auto-<UTC time>-<4 chars>`: the background's own run, at background start
  and every 3 minutes (alarm `tokenomics-selftest`). Because Safari's
  background unloads when idle and is woken every minute by the bridge
  heartbeat, a run starts only if the last one began at least 150 s ago
  (time kept in `storage.session`). Same background checks as the page asks
  for (all of them; none need a page or a user gesture), CryptoKey checks
  skipped while the background is a service worker, sign-in fetches skipped
  without consent. Writes nothing to `storage.local` but the key-store
  attempt marker, and runs the CryptoKey checks at most once per background
  start (see "A freeze only once" above).

Log lines: `selftest <runId> <seq> <line>` and `selftest <runId> done <total>`.

Read the last hour:

```
/usr/bin/log show --last 1h --info --style compact \
  --predicate 'subsystem == "com.robstout.tokenomics.safari.extension" AND category == "selftest"'
```

One run (page lines plus its background lines):

```
/usr/bin/log show --last 1h --info --style compact \
  --predicate 'subsystem == "com.robstout.tokenomics.safari.extension" AND category == "selftest" AND composedMessage CONTAINS "page-20261206T101530Z-ab12"'
```

Live: `/usr/bin/log stream --level info --predicate '<same predicate>'`.

No extra permissions are needed: the extension already has
`nativeMessaging`, the handler already runs for the bridge, and reading the
unified log for this subsystem needs no entitlement or admin rights on the
same Mac (`.notice` is stored by default; `--info` is only to be safe).

Not covered by Swift unit tests: the handler target
(`TokenomicsSafariExtension`) has no test target (`TokenomicsTests` tests the
menu-bar app only). The parser was checked with a throwaway `swiftc` build of
`SelfTestLogMessage.swift` (line, done, bridge request ignored, other kind,
missing fields, empty run id, 500-char cap), and the handler was type-checked
in Debug and Release; a Release `swiftc -O` build has no "selftest" string.

## Live checklist (Safari)

Build: `node build.mjs --safari --diagnostics`, `xcodegen generate` (new
Swift file `TokenomicsSafariExtension/SelfTestLogMessage.swift`), then build
and run the TokenomicsSafari scheme in **Debug**. Afterwards rebuild with
`node build.mjs --safari` before anything is packaged.

1. Safari › Settings › Extensions: turn Tokenomics off and on (fresh
   background). Within a few seconds the unified log (command above) shows an
   `auto-…` run; its `worker.env.context` line must say
   `page; manifest background: scripts`.
2. Open settings: the "Run self-test" link is at the top. Click it. Expected:
   - `page.env.context: ok — page; …` and `worker.env.context: ok — page;
     manifest background: scripts`.
   - `started: page key-store checks…`, then `page.idb.cryptoKey.generate`,
     `.put`, `.get`, `.use`, `.delete` each `ok`, `page.idb.deleteDatabase: ok`.
   - `started: worker key-store checks…`, then the same five `worker.…`
     lines `ok`. This is the background page's route; if it freezes here, the
     next load shows "Previous run stopped after: started: worker key-store
     checks…" (or the last `worker.idb.cryptoKey.*` line) and the log shows
     the same; report it, it means the page route deadlocks too.
   - `finished`, title "Tokenomics self-test: done". Reload: no "Previous run"
     block.
   - `page.fetch.*` / `worker.fetch.*`: note which say "signed in: yes" now
     that the background is a page (cookies; decides the in-tab reading
     question).
3. In the log: the page run's lines under `page-…`, the background's under
   `page-…-bg-main` / `-bg-keystore`, each closed by `done <total>`.
4. Normal Safari build (`node build.mjs --safari`, rebuild the app): paste a
   valid ElevenLabs key, Save → "Connected." within a few seconds, never stuck
   on "Checking key…". Popup opens and Refresh finishes. Reopen settings: the
   key shows as saved. Quit and reopen Safari: still saved and read.
5. Existing user path: with a plaintext key from 1.1.4 in `storage.local`,
   start the new build: the key is encrypted in place (no freeze, no
   "removed" notice).
6. Chrome: load `dist/`; save, read, remove a key as before. Its manifest is
   unchanged (`service_worker`), and no "Run self-test" link appears.

## Not verified

- Nothing here ran in a real Safari after the change: the background page,
  the guard, the self-test changes and the unified-log path are tested only
  with unit tests and builds. The Xcode app wasn't built here.
- Whether a CryptoKey put from the background **page** works in Safari 27.2.
  From source it takes `Document::serializeAndWrapCryptoKey` (synchronous IPC
  to the UI process, not a wait on its own thread), and the self-test's
  `page.idb.cryptoKey.*` lines measure the same route, but they didn't get
  to run in the sampled session.
- A key stored before (by the worker) may not unwrap in the page (different
  master-key source); the extension then treats it as "no key" and asks
  again. In practice no worker save ever completed on Safari 27.2.
- Safari 17 (macOS 14) runs Safari's older extension stack; Apple's doc
  allows a non-persistent MV3 background page there, but it isn't tested.
- That an automatic run finishes before Safari unloads an idle background
  page (fetch checks take a few seconds; pending work may not count as
  activity). A cut-off run shows up in the log as a run without `done`.
- That Safari delivers a `sendNativeMessage` already issued before the
  process freezes (the sender waits for the reply of the line before a risky
  step, so the line should be logged first).
- Whether Safari lets a typed `safari-web-extension://…/diagnostics/…` URL
  open (the new link avoids typing it).

## Update 2026-12-06 (late): self-test transport and lines

- Native log lines are sent one at a time, in order (a burst of parallel
  `sendNativeMessage` calls lost 22 lines of one run). A stuck send still
  gives up after 2 s and the queue moves on.
- Every background start sends `boot <build stamp>` first (run id
  `boot-…`); uncaught errors and unhandled rejections send
  `selftest crashed: <where>: <error>`; a section that throws prints a
  `fail — selftest crashed: …` line and the run goes on; a gated start-up run
  says `auto: not due (last run N s ago)`.
- Automatic run ids end with the profile's install id.
- `env.build`, `env.install`, `env.instance` lines; the background's run ends
  with `read.<provider>` lines (see `safari-api-host-permissions.md`). The
  self-test now writes `tokenomicsSelfTestInstallId` to `storage.local` as
  well as the key-store attempt marker.
