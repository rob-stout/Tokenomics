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
- `site-requests.ts`: the allowlist of requests per site (origin,
  method, path pattern, header names; no query strings; bodies only on the
  listed POSTs; header values and bodies themselves are not checked). Threat model in the file header and in `tab-fetch.ts`.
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

## In-tab reading: measured, designed, built (2026-12-06, late)

### Step A, measured live (Safari 27.2, build 7f632b9, 22:57 and 23:00)

Georgia Tech profile (install id `oxummx`, 13 tabs), all sites granted, the
owner signed in on every service:

- `tabs.query({ url })` works with only the host grants (no `tabs`
  permission), and shows the URL: `tab.query.<p>: 1 open, 1 with url visible`
  for claude, chatgpt, midjourney, grok, perplexity.
- Tabs loaded **before** the extension was turned on: content scripts don't
  answer (`tab.cs.<p>: no answer`), and `scripting.executeScript` fails with
  `Error: Invalid call to scripting.executeScript(). Could not execute script
  on this tab.` in both worlds. After a reload both work.
- After reloading: `tab.cs.claude: HTTP 200, readable, signed in: yes`,
  `tab.exec.isolated.claude: HTTP 200, readable, signed in: yes`;
  `tab.cs.leonardo`, `tab.exec.isolated.leonardo`, `tab.exec.main.leonardo`:
  signed in yes. `executeScript` returns the function's (async) result.
- The background page's own `fetch.*` stayed `signed in: no` for every
  cookie provider (cookies are never sent from the background).
- Lines 45–66 of that run were lost on the way to the unified log (many
  native messages in flight at once); the other providers' tab lines are in
  that gap, so ChatGPT, Midjourney, Grok, Perplexity and Udio were not
  measured on the in-tab route.
- Three profiles run three backgrounds (install ids `oxummx`, `74jjk8`,
  `91km5l`): the "double runs" were two profiles, not a bug.

### Design (built)

Readers take a `SiteFetch` (`site-fetch.ts`); only the transport differs.

- **Chrome and Edge:** `siteAccessFor` is chosen at build time and always
  hands back the background's own `fetch`. The in-tab transport
  (`tab-fetch.ts`: `executeScript` and the injected request) is not in their
  bundles. What is there is inert, behind the `__SAFARI_BUILD__` flag that is
  false for them: the allowlist table (`site-requests.ts`, used to know which
  providers read through a tab), the `siteTabState.<provider>` key names and
  the Safari popup copy. Their manifests are byte-identical to 5d4ce5c's.
- **Safari:** `site-transport.ts` → `tab-fetch.ts`. `openSiteTab` finds the
  site's tabs (`tabs.query` with the host grant), orders them (loaded, then
  active, then most recently used), and checks up to three with a tiny
  `executeScript` (`location.origin === <site>`) in the isolated world. The
  first that answers is used; if none can run scripts the state is
  `needs-reload`, if none are open `no-tab`. Each reader request is checked
  against the allowlist (`site-requests.ts`) and then run in that tab by a
  self-contained function (`requestInTab`), which hands back status, content
  type and a base64 body; the background rebuilds a `Response`, so readers
  parse it unchanged (binary-safe for Grok's gRPC-web).
- **Why executeScript and not a content-script listener:** both carried the
  sign-in in the measurement. executeScript needs no listener waiting in the
  page, so nothing on the page or in another extension can ask for a
  request; and it fails in exactly the same tabs (loaded before the
  extension), so it adds no gap.
- **No usable tab:** the reader doesn't run. The last reading stays, the
  provider is never marked signed out, and `siteTabState.<provider>` (one
  key per provider) in `storage.local` (consent-gated, cleared with
  everything else on "delete my data") records `no-tab` or `needs-reload`
  for the popup. A read through a
  tab (fresh or a real "signed out" from the site) clears it.
- **When Safari reads:** a content script (`site-opened.ts`, in
  `activity-watch` and `leonardo-watch`, Safari build only) sends
  `SITE_OPENED` with only the provider id when the site's page finishes
  loading and when its tab comes back into view (at most once a minute per
  tab); the existing activity triggers; the periodic alarms (they read only
  if a tab is usable); manual Refresh; a new site grant. A rate-limit backoff
  is respected except on Refresh, as before.
- **Leonardo:** the session (`/api/auth/get-session`) is read through the
  tab like the others; the balance is still read from the background with
  that token (api.leonardo.ai, Bearer). A token captured earlier still reads
  with no tab open. The separate content-script fetch from `ddaa317` is
  removed (one route).
- **ChatGPT:** exact reading and plan detection go through the tab; with no
  tab the stored reading (exact or estimate) is kept as is.
- **Precedence in the popup:** "Allow in Safari" (site not granted) >
  signed out > waiting for the tab > the usual sign-in copy.

### Threat model (also in `tab-fetch.ts` and `site-requests.ts`)

- Only the extension's background starts an in-tab request, from a reader
  it was already going to run; every reader checks consent first. There is
  no listener in the page.
- Only allowlisted requests: same origin as the tab, fixed method and path
  (Claude's org id must be a UUID), no query string, fragment or URL
  credentials, only the listed header names, bodies only on the listed
  POSTs. Checked in the background before anything is injected; the
  injected function also refuses if the tab has navigated to another origin.
  It never takes a URL or headers from the page.
- Isolated world: the page's scripts can't patch the `fetch` it uses or read
  what it returns.
- What comes back is the site's answer for the signed-in user, which Chrome
  reads from the background anyway. Nothing is logged.

### New user-facing strings (popup, Safari build only)

- Empty state, no tab open: "In Safari, Tokenomics reads your {Provider}
  usage from an open {site} tab. Open {site} to see it here." with the
  existing button "Open {site} →".
- Empty state, tab needs a reload: "Reload your {site} tab so Tokenomics can
  read your {Provider} usage." with the button "Reload {site} tab" (reloads
  that tab and brings it forward; changed in the review fixes below).
- Under an older reading, no tab: "Open {site} to update this reading."
- Under an older reading, tab needs a reload: "Reload your {site} tab to
  update this reading."

`{site}` is claude.ai, chatgpt.com, midjourney.com, grok.com, perplexity.ai,
udio.com or leonardo.ai.

### Self-test (diagnostics builds)

- `boot <build stamp>` at every background start, crash lines, and native
  log lines now sent one at a time in order (no more lost lines).
- Automatic runs carry the profile's install id at the end of the run id
  (`auto-<time>-<4 chars>-<install id>`), so every line and `done` name it.
- The measurement-only `tab.*` probes are replaced by one `read.<provider>`
  line per web provider, running the real poll (as the alarm does):
  `fresh reading`, `no tab open`, `tab needs reload`, `not granted (<hosts>)`,
  `signed out`, `skipped: rate-limited, backing off`, `no session or token
  yet (…)`, `no exact reading; local estimate kept`, or
  `failed (<HTTP status>) <error name: message>`, followed by
  `tabs N, used #i, refused #j: <error>; GET <path> <status>, …` (paths with
  ids replaced by `{id}`). Gemini and Suno (read in their own page) report
  their tab count and the age of the last reading.

### Live checklist (Safari, diagnostics build, Georgia Tech profile)

1. After the owner re-enables the extension, reload the service tabs.
2. Log: `boot 2…` line, then an `auto-…-oxummx` run with `read.claude`,
   `read.leonardo` (and every other signed-in provider) `fresh reading`,
   `read.geminiConsumer` / `read.elevenlabs` still reading,
   `worker.idb.cryptoKey.*` ok, and a `done` total that matches the line count.
3. Close the Claude tab, wait for a run: `read.claude: ok — no tab open —
   tabs 0`; the popup's Claude tab keeps the reading with "Open claude.ai to
   update this reading."
4. Open claude.ai again: a reading within seconds of the page loading, and
   the note goes away.
5. A tab left from before the extension was turned on: `tab needs reload`,
   popup says "Reload your … tab …"; reloading it reads.
6. Chrome: load `dist/`, every reader reads from the background as before.

### Still unverified

- Every live result for the in-tab route except Claude and Leonardo's
  sign-in probes (Step A above): the end-to-end `read.*` lines haven't run yet.
- Whether a background tab that has never been shown (Safari may not have
  loaded it) can run the script.
- Grok's binary request body and response through `executeScript` (unit-tested
  only).
- Safari 17 on macOS 14 (older extension stack): `tabs.query` URL
  visibility, `scripting.executeScript` results and isolated-world cookies
  there are untested.

## Review fixes (2026-12-07)

An independent review of HEAD 89a5f4b found the issues below. Each was
checked in the code first; all were real.

- **Private windows.** `orderSiteTabs` could pick a private-browsing tab, so
  a private session's reading would be stored and sent to the Mac. Tabs with
  `incognito: true` are now left out wherever a tab is chosen or counted for
  reading, and `SITE_OPENED` from a private tab starts no read. (Content
  scripts that report from inside a page, such as Gemini, Suno, ChatGPT's
  message counter and the ElevenLabs/Leonardo token capture, were not part of
  this change; Safari only runs them in private windows if the user allows the
  extension there.)
- **Tab states lost updates.** `siteTabState` was one object written
  read-modify-write, so polls running together overwrote each other. Now one
  key per provider (`siteTabState.<provider>`), written whole, and one
  provider's writes are applied in the order they were made. The popup reads
  and listens to the new keys; "delete my data" clears them
  (`storage.local.clear`). A test build's old `siteTabState` key is left
  unused (never shipped).
- **Key migration vs. time limits (all browsers).** A `TimeoutError` while
  encrypting a stored plaintext key leaves it in place and counts the attempt
  (`<key>MigrationAttempts`); the next background start tries again, three
  starts in all. After that, or on a definite failure (`DataCloneError`, the
  Safari service-worker guard, any other error), it is deleted and flagged as
  before. Saving a key stays strict.
- **Time limits on the in-tab route.** "Still on the site" check 5 s, each
  request's `executeScript` 20 s, the in-tab `fetch` aborts after 15 s
  (AbortController + setTimeout inside the injected function, so nothing
  depends on `AbortSignal.timeout`). A timeout is a failed read (the reader
  throws; auth state and the reading stay). `needs-reload` now only means
  Safari's "Could not execute script on this tab" on a tab that isn't
  loading; any other failure is a failed read. The popup's Refresh gives up
  after 60 s with the existing "Couldn't refresh" (all builds).
- **Leonardo stuck note.** With its tab usable but no session and no captured
  token, the poll now clears Leonardo's tab state.
- **Xcode Release guard.** The appex's copy script fails a Release build when
  `extension/dist-safari/diagnostics` exists. `distribute-appstore.sh` keeps
  its own check.
- **Hardening.** The injected request hands back nothing when the answer was
  redirected to another origin. Message provider ids are looked up as own
  properties. A cached Claude org id that isn't a UUID is dropped and fetched
  again. Self-test errors print a fixed text for JSON parse errors (their
  message quotes the body).
- **Self-test log.** A line that fails or times out is sent once more; the
  `done` message lists seq numbers that never went out, logged by the app's
  Debug handler as `selftest <run> done <total> missing <seq>,…`. A line
  whose first send arrived but whose answer timed out shows up twice (same
  seq).
- **Install id.** `tokenomicsSelfTestInstallId` is written on the first
  self-test run, before and without consent: six random characters,
  diagnostics builds only, nothing about the user. Kept on purpose (it tells
  profiles apart); cleared by "delete my data".
- **After a diagnostics build.** Installing a normal build over a diagnostics
  one leaves the `tokenomics-selftest` alarm (it wakes the background every
  3 minutes and is ignored) and the self-test's `storage.local` keys
  (`tokenomicsSelfTestInstallId`, the key-store attempt marker) in place.
  Store code does nothing about them on purpose: no self-test cleanup code in
  normal builds. Removing the extension clears both; "delete my data" clears
  the storage keys but not the alarm.

New user-facing string (popup, Safari build only): the needs-reload empty
state's button "Reload {site} tab", which reloads the site's tab the
background would read through and brings it forward (if that tab has gone,
it opens the site). The no-tab state keeps "Open {site} →".
