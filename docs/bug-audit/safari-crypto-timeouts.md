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

## What WebKit's source says (main, fetched 2026-12-06)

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

## Background page instead of service worker (decision input, nothing built)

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

**Recommendation:** run the self-test first (one Safari session). The page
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

Order: page main checks, worker main checks, then
`started: worker key-store checks…`, worker CryptoKey checks,
`started: page key-store checks…`, page CryptoKey checks, `finished`. If the
page freezes, the last "started" line says which context froze; screenshot it.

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

## Live checklist (Safari)

1. Self-test build, open the page, wait for "done" (or a freeze). Copy the
   report. Key questions: does `worker.idb.cryptoKey.put` time out or freeze
   while `worker.crypto.generateKey.*` is ok? Does `page.idb.cryptoKey.*`
   pass? Which `page.fetch.*` / `worker.fetch.*` say "signed in: yes" with
   the sites signed in?
2. Normal Safari build: paste a valid ElevenLabs key, Save. Within ~25 s the
   page must show either "Connected." or the storage-error text, never stay
   on "Checking key…". `storage.local` must not contain the key in plaintext.
3. Right after a failed save, open the popup: it must open and show data;
   Refresh must finish.
4. Save again in the same worker: it must try again (and fail or succeed),
   not hang immediately.
5. Chrome: save, read, remove a key as before (`dist/`); unchanged behaviour.

## Not verified

- Nothing here ran in a real Safari. The cause above is a hypothesis from
  WebKit main; Safari 27.2 may differ.
- Whether a JavaScript timeout can fire at all during the hang (not if the
  worker thread is blocked in the semaphore).
- Whether Safari lets a typed `safari-web-extension://…/diagnostics/…` URL
  open (it does for the options page's own tab; untested for a page not
  listed in the manifest).
- Background-page behaviour for crypto and cookies (inferred from source).
