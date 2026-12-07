# Safari: Leonardo (and the other web readers) show "Sign in" while signed in

Branch `fix/safari-api-host-permissions` (from `fix/bug-audit` @ 17d6a83). Not pushed or merged.

## What was wrong

There are two separate Safari problems. The second is the bigger one.

### 1. API hosts stay at "Ask" forever

Safari grants an extension's `host_permissions` one website at a time, and only
asks when the user visits that site ([Apple: Managing Safari web extension
permissions][apple-perms]). Nobody visits `api.leonardo.ai`,
`cloud.leonardo.ai` or `api.us.elevenlabs.io` as a page, so they stay at "Ask".

How that breaks a read (from WebKit source; installed Safari 27.2 runs this
code, see "Is Safari using this code?" below):

- The extension skips CORS only for hosts it has been granted
  (`WebExtensionContext::corsDisablingPatterns()` lists only granted patterns).
  For any other host, an extension fetch is a normal cross-origin request.
- `api.leonardo.ai/v1/graphql` refuses a preflight from any origin but
  `https://app.leonardo.ai` (checked with curl on 2026-12-06: 500 with no CORS
  headers for `safari-web-extension://…`, 204 with `Access-Control-Allow-Origin:
  https://app.leonardo.ai` for the site). So the read fails with `TypeError:
  Load failed`. That isn't an AuthError, so no snapshot and no "signed out"
  flag get stored, and the popup falls back to "Sign in to leonardo.ai".
- `api.us.elevenlabs.io` answers CORS with `*` for any origin, and WebKit lets
  a `*` allow-headers cover `Authorization` on requests sent without
  credentials (`CrossOriginPreflightResultCache.cpp`). So ElevenLabs may work
  without the grant. Not checked live. A refused token comes back as a 401
  with no CORS headers, so it shows up as a network error, not "signed out".
- `cloud.leonardo.ai` (the API-key path) echoes back any origin, so it works
  without a grant.

### 2. The service worker's requests go out without the site's cookies

The live console results (2026-12-06):

- Hosts at "Ask" (claude.ai, chatgpt.com, grok.com, udio.com, midjourney.com)
  failed CORS, as expected from (1).
- Right after granting app.leonardo.ai, the worker's
  `fetch(get-session, {credentials: 'include'})` still failed CORS. A later run
  of the same call got through CORS but returned `200 null` (no session), with
  the user signed in.

What WebKit's source says about this:

- **Why a grant didn't apply right away.** A service worker's CORS patterns
  are copied once, when the worker starts
  (`WebSWContextManagerConnection::installServiceWorker`:
  `pageConfiguration.corsDisablingPatterns = serviceWorkerPage->corsDisablingPatterns()`).
  For extension pages they're updated live
  (`updateCORSDisablingPatternsOnAllExtensionPages`), but the running worker
  only gets them after a restart. Safari stops idle workers, so in practice a
  grant applies from the next worker start.
- **Why there are no cookies.** Extension web views are set up with
  `_shouldRelaxThirdPartyCookieBlocking = YES`. The network process applies
  that per page ID (`NetworkProcess::shouldRelaxThirdPartyCookieBlockingForPage`),
  and a service worker runs under a newly generated page ID
  (`WebProcessProxy` → `RemoteWorkerInformation { WebPageProxyIdentifier::generate(), … }`).
  So a worker request gets Safari's normal cross-site cookie blocking
  ("Prevent cross-site tracking"): `NetworkStorageSession::thirdPartyCookieBlockingDecisionForRequest`.
  On top of that, a request from an extension page or worker to claude.ai
  counts as cross-site (`Document::isSameSiteForCookies`), so `SameSite=Lax`
  and `Strict` cookies wouldn't be sent even without that blocking. I found
  no extension-specific SameSite exception in WebCore's loader.

**Readers affected by (2):** every reader that calls a site with cookies from the
worker: Claude, ChatGPT (exact reading and plan detection), Midjourney, Grok,
Perplexity, Udio, and Leonardo's get-session. **Not affected:** Gemini (reads
inside the page), Suno (reads inside the page), ElevenLabs (Bearer token
grabbed in the page, or an API key), Leonardo's GraphQL and `/me` calls (Bearer
token or key).

## What changed

1. `959387f` **Ask Safari from the popup** (Safari build only).
   - `extension/src/site-access.ts` has one table of each provider's sites
     (page host plus API hosts). A test checks it covers exactly the
     manifest's `host_permissions`.
   - When a provider has no reading and some of its sites aren't allowed, the
     popup shows "Allow in Safari" instead of the sign-in copy. The button calls
     `permissions.request` straight from the click. WebKit rejects the call
     unless it's made during a user gesture (`WebExtensionAPIPermissions::request`).
   - After the request, the popup checks the sites again instead of trusting
     the answer. If the user set a site to Deny, WebKit resolves `true` without
     asking (`requestPermissionMatchPatterns` only prompts for patterns in a
     "requested" state; denied ones are skipped). In that case the popup says
     where to change it in Safari Settings.
   - The background listens for `permissions.onAdded` (fired for grants from
     the API and from Safari's own UI, `WebExtensionContext::permissionsDidChange`)
     and reads the affected providers straight away.
   - `build.mjs` defines `__SAFARI_BUILD__` for every bundle. Chrome and Edge
     builds return before any of this runs.
2. `65ebbd9` **No unhandled rejections.** Readers rethrow so Refresh can say
   which ones failed. The `void pollX()` callers (alarms, install, the Mac's
   refresh, token messages) now drop that already-logged error through one
   `detach()` helper.
3. `ddaa317` **Leonardo session from the page** (Safari build only). The
   leonardo.ai content script calls `/api/auth/get-session` from the page.
   There it's a same-site request and the cookie goes with it. The script
   sends the token through the existing `LEONARDO_TOKEN` path, which keeps it
   in memory only and is consent-gated. This also gives a first reading when
   the user opens the site, instead of after up to 10 minutes.

Consent is unchanged. Nothing new runs before agreement: the popup button only
shows after consent, the `onAdded` handler checks `hasConsent()`, and the
content script checks it before fetching.

## New user-facing strings (popup, Safari build only)

- Body: "Safari needs your OK before Tokenomics can read your {Provider} usage."
- Button: "Allow in Safari"
- After a refused request: "Safari is blocking Tokenomics on {hosts}. To fix it,
  open Safari › Settings › Websites, choose Tokenomics, and set {them|it} to Allow."
  `{hosts}` is a list like "api.leonardo.ai and cloud.leonardo.ai".

## Still open: the other cookie readers (not built, options below)

The "Allow in Safari" button fixes CORS. On its own it won't make Claude,
ChatGPT, Midjourney, Grok, Perplexity or Udio read in Safari, because their
cookies still aren't sent (2). After allowing, those tabs go back to "Sign in
to …".

| Option | What | Size (Claude-built) | Catch |
|---|---|---|---|
| A. Background page instead of service worker (Safari) | `background: { scripts: ["background.js"] }` in the Safari manifest transform. A page uses its real page ID, so cookie blocking is relaxed and CORS grants apply live | ~30 min | Probably not enough: the request is still cross-site, so `SameSite=Lax` session cookies aren't sent. Cheap to try. |
| B1. Read through an open tab (Safari) | Background finds an open tab of the site and runs a small fetch there with `scripting.executeScript` (the Safari build already has `scripting`). Readers get a fetch function passed in | ~2–4 h + live check of 6 sites | Only reads while a tab of that site is open. The last reading stays otherwise. |
| B2. Content script per site (Gemini/Suno model) | Each site's content script reads on load or after activity and sends the result | ~4–6 h | Same "tab open" limit. More code. |

Update 2026-12-06: the background-page option (A) is evaluated in more detail,
with sources, in `safari-crypto-timeouts.md`, together with a third worker
problem (saving an API key hangs). A `--diagnostics` build has a self-test
page that measures page vs worker cookies, CORS and crypto without the console.

Quick live test that splits ITP from SameSite: temporarily turn off Safari ›
Settings › Privacy › "Prevent cross-site tracking", restart Safari, and run the
get-session fetch in the worker console again. If it now returns a session, A is
worth trying. If it's still `null`, the cookie is SameSite and only B works.

## Live checklist (Safari, build with `node build.mjs --safari`, then the TokenomicsSafari scheme)

1. In Safari › Settings › Websites › Tokenomics, set api.leonardo.ai and
   cloud.leonardo.ai back to Ask. Open the popup's Leonardo tab. It should say
   "Safari needs your OK…" with "Allow in Safari", and must not say "Sign in".
2. Click "Allow in Safari". Safari should show one prompt covering the missing
   Leonardo hosts. Allow it. Check that Settings › Websites shows them as Allow.
3. Open app.leonardo.ai while signed in. Within a few seconds the worker
   console should log "leonardo cognito token received" and then
   "leonardo poll ok". The popup's Leonardo tab should show the balance. If the
   poll fails with "Load failed", toggle the extension off and on (the worker's
   CORS list only refreshes when the worker restarts) and reload the page.
4. Set api.leonardo.ai to Deny, open the Leonardo tab, and click "Allow in
   Safari". It should switch to the "Safari is blocking…" text without a prompt.
5. ElevenLabs: open elevenlabs.io signed in, then check whether the tab shows
   usage while api.us.elevenlabs.io is still at Ask. That tells us whether the
   grant is needed there at all.
6. Worker console: no more "Unhandled Promise Rejection" after failed polls.
7. Chrome: load `dist/`. No "Allow in Safari" anywhere; Leonardo and Claude
   behave as before.

## Not verified

- Nothing here has been run in a real Safari. The Safari behaviour above comes
  from WebKit `main` source (fetched 2026-12-06). Shipping Safari 27.2 may lag
  behind it.
- What Safari's prompt looks like for `permissions.request` with several origins.
  WebKit passes all needed patterns to Safari's delegate in one call and grants
  all or none.
- Whether Safari shows its prompt while the popover is open, or closes the popup
  first. If the popup closes, the background's `onAdded` still triggers the read.
- That a content-script fetch in Safari carries the page's first-party cookies.
  The Leonardo fix relies on this, and so does option B.
- ElevenLabs without the API-host grant (see above).
- Safari 17 on macOS 14 uses Safari's older extension stack, and none of the
  WebKit sources here apply to it.

## Sources

- Apple, Managing Safari web extension permissions:
  <https://developer.apple.com/documentation/safariservices/managing-safari-web-extension-permissions>
- MDN browser-compat-data, `webextensions/api/permissions.json`. Safari notes:
  "Only specific origin patterns will prompt the user", and the user is
  prompted again for permissions previously granted and then removed.
- WebKit source (github.com/WebKit/WebKit, main):
  - `Source/WebKit/WebProcess/Extensions/API/Cocoa/WebExtensionAPIPermissionsCocoa.mm`
    (user-gesture check; requests must match manifest patterns)
  - `Source/WebKit/UIProcess/Extensions/Cocoa/API/WebExtensionContextAPIPermissionsCocoa.mm`
    (all-or-none grant; `contains` only counts granted patterns)
  - `Source/WebKit/UIProcess/Extensions/WebExtensionContext.cpp`
    (`permissionState`, `needsPermission`, `corsDisablingPatterns`)
  - `Source/WebKit/UIProcess/Extensions/Cocoa/WebExtensionContextCocoa.mm`
    (`requestPermissionMatchPatterns`, `permissionsDidChange` → `onAdded`,
    `webViewConfiguration` → `_shouldRelaxThirdPartyCookieBlocking`)
  - `Source/WebKit/WebProcess/Storage/WebSWContextManagerConnection.cpp`
    (worker copies CORS patterns at start)
  - `Source/WebKit/UIProcess/WebProcessProxy.cpp` (worker page ID generated)
  - `Source/WebKit/NetworkProcess/NetworkProcess.cpp`,
    `Source/WebKit/Shared/NetworkStorageSession.cpp` (cookie blocking per page ID)
  - `Source/WebCore/loader/cache/CrossOriginPreflightResultCache.cpp` (`*` header rule)
  - `Source/WebCore/dom/Document.cpp` (`isSameSiteForCookies`)
- **Is Safari using this code?** On this Mac (Safari 27.2),
  `dyld_info -imports` on `SafariSharedUI.framework` lists
  `WKWebExtensionController`, `WKWebExtensionContext` and the
  `_WKWebExtensionContextPermissionMatchPatternsWereGrantedNotification`
  family from WebKit. So Safari's extension support is WebKit's
  WKWebExtension implementation.

[apple-perms]: https://developer.apple.com/documentation/safariservices/managing-safari-web-extension-permissions

## In-tab reading (2026-12-06, in progress, not wired up)

### What the background page measured (before this work)

Automatic self-test, Safari 27.2, background as a non-persistent page, all 13
origins granted, the owner signed in with a tab open for each service in the
"Georgia Tech" profile: every background-page sign-in probe was readable but
signed out (claude 403, chatgpt 200 without a session, midjourney 401, grok
401, perplexity 200 without a session, udio 401, leonardo 200 `null`,
elevenlabs 401 = not a cookie session). So the background page fixed CORS
and CryptoKey storage but not cookies: the remaining cookie-readers need to
read from the site's own tab.

### Step A probes (built, not yet measured live)

`--diagnostics` builds now add, in the background's run only and only after
consent:

- `env.build: <short commit> <ISO build time>` (stamped by build.mjs), so a
  run from a fresh build can be told from an older copy.
- `env.install: <random id>` saved once per profile in `storage.local`
  (`tokenomicsSelfTestInstallId`; "(new)" the first time), and
  `env.instance: <random id> since <time>` per loaded copy of the background.
  Two runs with different install ids are two profiles; the same install id
  with different instance ids is two background starts.
- `tab.all: N tabs, M with url visible` (tells whether Safari shows tab URLs
  without the `tabs` permission).
- Per cookie provider: `tab.query.<p>: N open, M with url visible`
  (`tabs.query({ url })` with only the host grant), then either
  `tab.none.<p>` or three routes, each printing only status and signed-in
  yes/no: `tab.cs.<p>` (content script already in the tab does the request
  when asked through `tabs.sendMessage`; listener in `activity-watch` and
  `leonardo-watch`, diagnostics builds only), `tab.exec.isolated.<p>` and
  `tab.exec.main.<p>` (`scripting.executeScript` with a self-contained
  function; also shows whether Safari returns the function's result).

### Why the live loop stopped

At 21:04:48 (the first rebuild with these probes) and again at 21:09:28
(Safari relaunch) and 21:14:21 (another rebuild), Safari logged
`[com.apple.Safari:Extensions] Disabling and blocking extension with
identifier: <private>`, and the extension's `Enabled` flag is `false` in
every profile's `WebExtensions/Extensions.plist` (last changed
2026-12-07 04:00:01Z, the rebuild before). No background start, bridge
heartbeat or self-test line has appeared since 21:04:25. The same message
also appeared at 21:00:01, when runs still happened, so the exact rule isn't
known. The Debug app is signed "Apple Development" (not App Store, not
notarized); Safari runs such builds only with Settings › Developer › "Allow
unsigned extensions", which resets every time Safari quits. Re-enabling needs
the owner (a click plus authentication in Safari).

### Groundwork for the design (built and unit-tested, not wired)

- `site-fetch.ts`: `SiteFetch` (fetch-shaped). Every cookie reader now takes
  one as an optional last argument, default `directFetch` (the background's
  own `fetch`), so Chrome and Edge behave exactly as before and the parsing
  and mapping code is shared. Readers: Claude, ChatGPT (plan, session, Codex
  usage, chat limits), Midjourney, Grok (subscriptions, credits, rate limits),
  Perplexity (all five calls), Udio, Leonardo's get-session.
- `site-requests.ts`: the allowlist of exact requests per site (origin,
  method, path, header names; no query strings; bodies only on the listed
  POSTs). Threat model in the file header and in `tab-fetch.ts`.
- `tab-fetch.ts`: the candidate Safari transport. Finds the best open tab of
  the site (`pickSiteTab`), checks the request against the allowlist, runs a
  self-contained function in the tab's isolated world with
  `scripting.executeScript`, and rebuilds a `Response` from status, content
  type and base64 body (binary-safe for Grok's gRPC-web). Throws
  `NoSiteTabError` / `TabFetchError`. Chosen tentatively because it needs no
  listener in the page; whether Safari returns `executeScript` results, and
  whether the isolated-world fetch carries the cookie, is exactly what Step A
  measures. If `tab.cs.*` is the only route that works, the same allowlist
  moves into a content-script listener instead.

Still to do once the extension runs again: measure Step A, pick the route,
wire it into the polls (no-tab state, never flip to "signed out" without a
tab, read on tab load/return, activity, alarm with a tab open, manual
refresh), the popup's "open the site to update" state, `read.<provider>`
self-test lines, then the live check and doc update.

### Update 22:40: why the self-test was silent, and what disables the extension

- After the owner re-enabled Tokenomics at 22:06, Safari ran a *different
  copy* of the app: `ps` showed the extension process at
  `~/Applications/Tokenomics for Safari.app/…/TokenomicsSafariExtension.appex`
  (built 11:51 that day, no `diagnostics/`, no `selftest` code in its Swift
  handler), not the Debug build in
  `tokenomics-worktrees/safari-test-build/DerivedData`. Both have the same
  bundle id. So the silence was not a bug in the probe build; that build
  never ran. At 21:00 the DerivedData copy was the one running (tccd logged
  its binary path for pid 50309).
- Every in-place rebuild of the DerivedData copy (21:00:01, 21:04:48,
  21:14:21, 22:38:42) was followed within a second by Safari logging
  `Disabling and blocking extension with identifier: <private>` (several
  times) and every profile's `Enabled` flag going to `false`. So rebuilding
  in place is not a reliable loop on this Mac: each new build needs the owner
  to turn the extension on again.
- The self-test now starts every background with `boot <build stamp>` and
  reports crashes as lines (`selftest crashed: <section>: …`, uncaught
  errors and unhandled rejections), plus `auto: not due (…)` when the
  start-up run is gated, so a silent run can no longer be mistaken for a
  crash.
