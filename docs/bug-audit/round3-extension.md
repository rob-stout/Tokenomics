# Bug audit, round 3 (final, browser side): second opinion on round 2, the three builds side by side, and the unsaved-response readers

Branch `fix/bug-audit` at `f5745b2`. Read-only: no source file was changed, nothing was committed, no test was added to the repo.

**What was run.** Scratch work is in `/private/tmp/claude-501/-Users-jarvis-projects-Tokenomics/1ef15346-346c-42e8-b0de-4792676cfc4e/scratchpad/audit-r3-ext/`.

- `ext/`: a copy of `extension/` (with `node_modules` symlinked). I built all three variants there (`node build.mjs`, `--store`, `--safari`) so the repo's `dist*` folders were not touched.
- `rel/`: the shipped 1.1.5 packages from `tokenomics-worktrees/ext-apikeys/extension/release/{chrome,edge,safari}`, unpacked for comparison. The Safari `.pkg` was expanded with `pkgutil`.
- `swift/iso3.swift`: `JSONDecoder` `.iso8601` and `Date.ISO8601FormatStyle().parse` run against ten date strings on this Mac (macOS 27.2.1, built with `-target arm64-apple-macos14.0`).
- `probe/mj.ts`: the real reader mappers (Midjourney, Suno, Leonardo, ElevenLabs, Grok) fed edge-case bodies, bundled with esbuild and run in node.
- `bcd/data.json`: MDN browser-compat-data 8.1.12 (published 2026-12-03), queried for every API and manifest key the extension uses.
- `appledocs/`: Apple's documentation JSON for `Date.ISO8601FormatStyle.includingFractionalSeconds`, `DateComponents.ISO8601FormatStyle`, `JSONDecoder.DateDecodingStrategy.iso8601` and Safari native messaging.
- I also re-read round 2's swift-foundation clone at the `swift-6.0-RELEASE`, `swift-6.1-RELEASE` and `swift-6.2-RELEASE` tags.
- **Public lookups only:** the Edge Add-ons and Chrome Web Store listings, the iTunes lookup API, and GitHub issues for `rob-stout/Tokenomics`.

No real accounts, no browser profile, no bridge files, no host manifests and no installed app were touched. I didn't run the Swift test suite.

---

## Part 1: second opinion on C1 and CD2-1 to CD2-6

### Verdict table

| ID | Round 2 said | My verdict | Severity | One-line reason |
|---|---|---|---|---|
| C1 | critical | **AGREE** (proven from source and Apple's docs; not run on 14 or 15) | **critical** for anyone on macOS 14 or 15 | Both hosts decode with plain `.iso8601`. Every request carries `toISOString()` milliseconds. Fractional seconds are only accepted from Swift 6.2 Foundation, which shipped with macOS 26. |
| CD2-1 | medium | **AGREE** (I re-ran it) | medium (latent) | On this macOS 27 Mac, 5 of 10 JS-valid date strings are still rejected by the decoder, and one bad date fails the whole request. Today's passthroughs are all full timestamps, so this is latent. |
| CD2-2 | medium | **AGREE**, severity lowered | **low-medium** | `revokeConsentAndClear` is only `storage.local.clear()`, and the merge never deletes keys. The bridged copy stays for up to 48 h, but only on the user's own Mac, and the copy says the extension deletes what *it* stored. |
| CD2-3 | medium (operational) | **AGREE**, re-checked live today | medium as a process gap / **low** user impact today | The Edge listing still reports 1.1.2 (last updated 2026-11-25) and `activeInstallCount: 0`. |
| CD2-4 | low (latent) | **AGREE** | low (latent) | `main.swift:126-129` and `SafariWebExtensionHandler.swift:44-47` reject `schemaVersion > 1` before checking whether the request decodes. |
| CD2-5 | low (latent) | **AGREE** | low (latent) | The Safari handler (1.1.x) and the menu-bar app (2.10.x) compile separate copies of `BridgeWireTypes.swift`, and both re-encode `ext-side.json` from their own structs. |
| CD2-6 | low | **AGREE** | low | `BridgeMerger.merge` (Chrome and Edge share one file) and `combine` (Chromium vs Safari) keep the newest `capturedAt` per provider. Two accounts take turns. |

**Counts:** 7 reviewed, 7 agreed, 0 refuted, 2 severity changes (CD2-2 lowered; CD2-3 split into process gap vs user impact).

### C1 evidence

**The decoder.** Both hosts use the same decoder: `JSONDecoder.bridge` with `dateDecodingStrategy = .iso8601` (`Tokenomics/Models/BridgeWireTypes.swift:121-127`).

- **Chrome/Edge host:** `TokenomicsBridge/main.swift:118`. On failure, `exitWithError` writes an `ok:false` frame, then exits with code 1 (`main.swift:55-69`). It also logs `ERROR: decode failed…` to `~/Library/Logs/Tokenomics/bridge.log`.
- **Safari handler:** `TokenomicsSafariExtension/SafariWebExtensionHandler.swift:37`. On failure it returns an `ok:false` reply and logs to os_log, category `bridge`.
- **Same answer:** neither target ships its own Foundation. `project.yml`'s only package is Sparkle, so both run the system Foundation of whatever macOS the user has.

**Deployment targets** (`project.yml`): every target is `14.0`.

- base `MACOSX_DEPLOYMENT_TARGET`: line 14
- `TokenomicsBridge`: line 208
- `TokenomicsSafari`: lines 250 and 306
- `TokenomicsSafariExtension`: lines 347 and 409
- The shipped Safari 1.1.5 (5) `.pkg` has `LSMinimumSystemVersion = 14.0` in both the app and the appex, built against `DTPlatformVersion 27.2`.

**What the extension sends:**

- `envelopeSentAt: new Date().toISOString()` (`bridge.ts:270`) is on every request, including the boot ping and the heartbeat. `toISOString()` always emits exactly three fraction digits (ECMAScript `Date.prototype.toISOString`), so no request avoids it.
- `capturedAt` comes from `toISOString()` too (`bridge.ts:165`).
- Some passthrough values carry 6-digit fractions:
  - Perplexity `reset_date` (`'2026-12-07T19:11:48.858000Z'`, `perplexity.test.ts:301`)
  - Claude `resets_at` (`…59.582303+00:00`)

**What Foundation does, by release:**

| Foundation | `.iso8601` decode path | Fractional seconds with the default style |
|---|---|---|
| swift-foundation `swift-6.0-RELEASE` and `swift-6.1-RELEASE` (macOS 15 era) | `JSONDecoder.swift:643-648`: `Date.ISO8601FormatStyle().parse(string)` | **Rejected.** `Date+ISO8601FormatStyle.swift:705-710` reads a `.` only `if includingFractionalSeconds`, and the next byte must be the zone. |
| macOS 14 (Swift 5.9/5.10 era) | ICU-based `ISO8601FormatStyle`, or the older `ISO8601DateFormatter(.withInternetDateTime)` | **Rejected** either way. Round 2 showed `ISO8601DateFormatter()` returns nil for `.123Z` even on macOS 27. |
| swift-foundation `swift-6.2-RELEASE` (macOS 26) | same call | **Accepted.** Proposal SF-0021 ("Intended Release: Swift 6.2", PR #1209, commit 63cfcb9 of 2025-04-04): "`ISO8601FormatStyle` will now always allow fractional seconds regardless of the setting." |

**Apple's own docs tie the change to macOS 26.** These are primary sources, fetched as JSON from developer.apple.com:

- The `Date.ISO8601FormatStyle.includingFractionalSeconds` page reads: *"Before Swift 6.2, if true when parsing, fractional seconds must be present. If false when parsing, fractional seconds must not be present. After Swift 6.2, fractional seconds may be present in the String regardless of the setting of this property."*
- `DateComponents.ISO8601FormatStyle`, which came in the same PR, is listed as **macOS 26.0+ / iOS 26.0+**.
- swift-foundation's `Package.swift` at 6.2 maps the 6.2 availability to "macOS 26, iOS 26".

**Run on this Mac (macOS 27.2.1, binary targeting 14.0):**

- `JSONDecoder` `.iso8601` and `Date.ISO8601FormatStyle().parse` gave the same verdict on all 10 strings, which is consistent with the decoder calling the format style.
- They accept `.222Z`, `.858000Z` and `.582303+00:00`.
- Building with a 14.0 deployment target did not switch the lenient behaviour off. So there is no linked-on-or-after gate, and the behaviour depends on the running OS alone.

**Evidence that the bridge ever worked on macOS 14 or 15: none found.**

- `docs/` (outside `docs/bug-audit/`) has no record of a bridge test on Sonoma or Sequoia. The only "macOS 14" and "Sequoia" mentions are widget sizes, motion APIs and the deployment-target upgrade.
- `docs/portfolio-log.md` never mentions the bridge.
- `git log --all` has no commit mentioning fractional seconds, `iso8601` or "decode failed". The bridge decoder dates from 4ec0665 (2026-05-14) and has never changed.
- GitHub has 1 issue in total (#11, Codex), none about the extension.
- Every shipped build was made on SDK 27.2, and the memory notes say all live testing happened on the owner's Mac. Development started in May 2026, after macOS 26 shipped, so the owner most likely never ran the bridge on macOS 14 or 15.
- The Swift test suite runs on that same Mac, so it can't catch this either.

That fits C1 rather than contradicting it. It is absence of evidence, though, not proof.

**What is proven, what is inferred, and what needs a run:**

- **Proven:**
  - Both hosts use `.iso8601` through the system Foundation.
  - Every request carries millisecond dates.
  - The open-source parser at the 6.0 and 6.1 tags rejects them.
  - Apple's docs say the leniency starts with Swift 6.2, released alongside macOS 26 APIs.
  - Deployment targets are 14.0.
- **Inferred from source:** that the Foundation in macOS 15.x is the 6.0/6.1 code and macOS 14's is strict too. Darwin Foundation is built from swift-foundation, which the Swift Forums announcement says "aligns with macOS 15 and iOS 18". I found no back-port to 15.x.
- **Needs a run on macOS 14 or 15:** whether any 14.x or 15.x point release back-ported the change. One run of `iso3` (or round 2's `iso.swift`) on a macOS 15 VM settles it. So does one look at `bridge.log` from a real 14/15 user.
- **Visible symptoms on 14/15 if C1 holds:**
  - **Safari:** the "Tokenomics for Safari" window says *"Waiting for your first visit to a supported site."* forever, because `ext-side.json` is never written (`ContentView.swift:77-79`).
  - **Chrome/Edge:** `bridge.log` fills with "decode failed", and the popup still shows "Mac app connected" (C2).

---

## Part 2: the three builds side by side

### How each build is made

- `build.mjs` has **no Edge mode**. The Edge zip is a byte-identical copy of the Chrome store zip (`diff -rq` of the two shipped 1.1.5 zips: identical).
- `build.mjs` has no output-dir override. The output dir is fixed relative to the working directory, so I built from a scratch copy.
- **The shipped 1.1.5 packages match today's source.**
  - Chrome zip vs my `--store` build: identical manifest, and every JS file differs only in esbuild's `node_modules` path comments.
  - Safari `.pkg` appex `Resources` vs my `--safari` build: identical manifest, and identical JS apart from path comments.

### Comparison table

| | Chrome (Web Store) | Edge (Add-ons) | Safari (Mac App Store, "Tokenomics for Safari") |
|---|---|---|---|
| Build command | `node build.mjs --store` → `dist-store/`, `release/tokenomics-chrome-1.1.5.zip` | same zip, renamed `tokenomics-edge-1.1.5.zip` | `node build.mjs --safari` → `dist-safari/`, copied into `TokenomicsSafariExtension.appex/Contents/Resources` |
| `name` / `description` / `version` | "Tokenomics: AI Usage & Limits Tracker" / same / 1.1.5 | identical | identical |
| `key` | removed | removed | removed (only the unpacked dev build keeps it → ID `gcjaebik…`, C8) |
| `permissions` | `storage`, `alarms`, `nativeMessaging` | identical | identical |
| `host_permissions` | 13 sites | identical | identical, but **not granted at install**: per-site, through Safari's toolbar popover (see X3-2) |
| `background` | `service_worker` + `type: module` | identical | classic `background.js` (IIFE), `type` removed. BCD: Safari supports `type: module` from 16.4, so `build.mjs:7-9,62-66` is out of date but harmless. |
| `content_scripts` | 8 entries; `gemini-main` and `leonardo-main` use `world: MAIN` | identical | identical; `world` needs Safari 18 (D4; also affects Leonardo, X3-7) |
| `options_ui.open_in_tab` | honoured | honoured | always a tab (BCD: partial) |
| `browser_specific_settings`, `update_url`, `minimum_chrome_version` | none | none | none |
| `icons` / `action.default_icon` | 16/32/128 | same | same. No 48/96/256/512 sizes, so Safari Settings scales up the 128 (cosmetic) |
| Minified | no (readable for review) | no | **yes** (`minify: !watch && !store`) |
| `console.log`/`debug` stripped | yes | yes | yes |
| Native target | NMH `com.tokenomics.bridge` → `Tokenomics.app/Contents/Helpers/TokenomicsBridge` (separate process per message) | same helper, through Edge's `NativeMessagingHosts` | in-process `SafariWebExtensionHandler` in the MAS appex. The host name is ignored ([Apple](https://developer.apple.com/documentation/safariservices/messaging-between-the-app-and-javascript-in-a-safari-web-extension): "Safari ignores the [application] parameter") |
| Bridge files | `~/Library/Application Support/Tokenomics/Bridge` | **same folder as Chrome** (CD2-6) | `~/Library/Group Containers/group.com.robstout.tokenomics` |
| Allowed extension ID | `nolficmmhjkgmoclepbclpmefilhlejl` | `akeboakoapnlcliaebljgefnihpmohhk` | n/a |
| `macAppVersion` in replies | menu-bar app version, or "unknown" | same | **the Safari app's own version** (1.1.5), even with no menu-bar app (C3) |
| Live store version today | 1.1.5 | **1.1.2**, 0 active installs | not listed (iTunes lookup: 0 results) |
| How the Mac app sends users there | `BrowserExtensionConnector.webStoreURL` (Chrome Web Store) | **also the Chrome Web Store URL** (X3-6) | `appStoreURL` = `trytokenomics.com/help/browsers` (placeholder, TODO at `:113-119`) |
| Links inside the extension | `trytokenomics.com` only (popup banner, empty state); no store links | same | same |

### Each API the code calls, per browser

Source: MDN BCD 8.1.12 (2026-12-03). Pages: `developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/<api>` and `…/manifest.json/<key>`.

| API / key | Chrome | Edge | Safari | Notes |
|---|---|---|---|---|
| `storage.local` get/set/remove/clear, `storage.onChanged` | ✓ | ✓ | ✓ (14) | |
| `alarms.create` / `onAlarm` (1-minute heartbeat) | ✓ | ✓ | ✓ (14) | Whether Safari keeps alarms across a quit and relaunch, and whether it fires `onStartup`, is a live check |
| `runtime.sendNativeMessage` (callback form, `chrome.*` namespace) | ✓ | ✓ | ✓ (14) | Safari routes to the containing app's handler. The callback plus `chrome.runtime.lastError` path on Safari is unverified (round 2 list). The `'host not found'` text check is Chromium-only. |
| `runtime.openOptionsPage`, `onInstalled`, `onStartup`, `onMessage`, `sendMessage`, `id` | ✓ | ✓ | ✓ (14) | |
| `action.setBadgeText` | ✓ | ✓ | ✓ (15.4) | |
| `action.setBadgeBackgroundColor` | ✓ | ✓ | **silent no-op** (BCD: "API exists, but has no effect") | The badge uses Safari's own colour |
| `action.setBadgeTextColor` | ✓ (110) | ✓ (110) | **not supported** | Guarded by `'setBadgeTextColor' in browser.action` (`background.ts:788`), so no error |
| `content_scripts[].world` | ✓ (111) | ✓ (111) | 18 | Safari 17 runs the script in the isolated world instead, so it fails quietly (D4, X3-7) |
| `background.type: module` | ✓ (92) | ✓ (92) | 16.4 | Not used on Safari |
| `host_permissions` | granted at install | granted at install | 15.4; **"Content scripts are not applied to tabs until the user grants permission via the extension's access popover"** | X3-2 |
| `permissions.contains` / `request` | n/a | n/a | ✓ (14) | **Not used anywhere**, but it's the fix for X3-2 |
| `scripting`, `cookies`, `storage.session`, `declarativeNetRequest`, `offscreen`, `tabs` | not used | not used | not used | `grep` of `src/` (excluding tests and mocks) finds none of them |

Service-worker `fetch(…, {credentials:'include'})` is the cookie path for Claude, Grok, Perplexity, Midjourney, Udio and the Leonardo session. It still needs a live check on Safari, because ITP and per-site grants apply (round 2 list).

### What Safari silently doesn't do

- Badge background colour (no-op) and badge text colour (unsupported; guarded).
- `world: MAIN` on Safari 17 (`gemini-main`, `leonardo-main`).
- Content scripts and, most likely, service-worker reads on any site the user hasn't granted in the toolbar popover. No error reaches the UI (X3-2).
- `options_ui.open_in_tab: false`: not used, so no effect.

### Safari wrapper app (`TokenomicsSafari/`)

- **What it tells the user:**
  - When disabled: "Turn on Tokenomics in Safari / Turn it on, then allow it on the sites you want it to read…", with an "Open Safari Extensions…" button.
  - When enabled: "Tokenomics is on." plus either "Last synced <relative>." or "Waiting for your first visit to a supported site."
  - Always shown: a footer linking to `trytokenomics.com`, Privacy and Help.
- **The "enabled" check can be wrong.** It is `SFSafariExtensionManager.getStateOfSafariExtension` → `state?.isEnabled ?? false` (`SafariExtensionStatus.swift:65-73`). Details are in X3-8:
  - an API error shows "Turn on"
  - it doesn't reflect per-profile, private-window or per-site grants
  - "Last synced" is driven by the consent-less 1-minute heartbeat, not by any site being read
  - on macOS 14/15, C1 freezes it at "Waiting…"
- **If the menu-bar app isn't installed:**
  - The wrapper says nothing about it.
  - The extension popup shows "Mac app connected" (C3): the handler answers `ok:true` from a missing `mac-side.json`.
  - Copilot, Cursor and Gemini CLI tabs show "tracked by the Tokenomics Mac app… Get the Mac app →".
- **Same request, same answer?** Yes, apart from three things:
  1. `macAppVersion` (the Safari app's version vs the menu-bar app's).
  2. The error path: the helper exits with code 1 after writing the reply; the Safari handler completes the request normally. The extension sees the same `ok:false` either way.
  3. Each source merges against **its own** `ext-side.json`, and the Mac combines the two afterwards (CD2-6).

  Decoding, the schema check, the merge, the compose step and the `.iso8601` decoder are all the same code (`BridgeCore.swift`, `BridgeWireTypes.swift`).

### Version consistency

- **All aligned:**
  - `extension/src/manifest.json` 1.1.5
  - `extension/package.json` 1.1.5
  - `project.yml` Safari targets 1.1.5 (5) at lines 282-283 and 391-392
  - `TokenomicsSafari/Info.plist` and `TokenomicsSafariExtension/Info.plist` 1.1.5 (5)
  - the shipped `.pkg` 1.1.5 (5)
- **No version is hard-coded in any UI string.** The only match is a comment at `storage.ts:74`.
- **Drift:**
  - Edge is live at 1.1.2 (CD2-3).
  - `CLAUDE.md` says "2.9.0 (build 64)"; `project.yml` says 2.10.5 (73). Round 2 noted this; it's docs only.

---

## Part 3: readers that lack real saved responses

What the user sees in each case. "Kept" means the old snapshot stays with its old `capturedAt`: the popup says "Updated Xh ago", and the Mac ages it out through `WebPoolFreshness`. "Generic" means a non-auth, non-429 error: it is logged, rethrown, no backoff, the next alarm retries, and Refresh fails silently (X3-5).

| Reader | 401/403 | 429 | HTML or non-JSON 200 | `{}` / missing fields / `null` | Signed out |
|---|---|---|---|---|---|
| **Grok** (`grok.ts`) | `AuthError` → `grokAuth=unauthenticated`, kept (D1) | backoff 5→60 min | `res.json()` throws → generic, kept | **"0 of 0 left", 0%, plan "Grok", marked authenticated, bridged** (X3-1) | Subscriptions fail → plan from a cache **up to 6 h old** (`PLAN_CACHE_TTL_MS`). Then rate-limits: a 401 → AuthError. **A 200 anonymous quota would be shown as the user's**, labelled with the cached plan. NEEDS-LIVE-CHECK. |
| Grok paid (gRPC-web credits) | AuthError | backoff | non-`grpc-web` content type → `null` → falls back to rate-limits | no data frame (trailers-only gRPC error with HTTP 200) → `null` → fallback | fallback as above. Robust. |
| **Midjourney** (`midjourney.ts`) | AuthError (a Cloudflare challenge 403 lands here too) | backoff | generic, kept | `{}` → "No plan / No active subscription", 0%. `plans[]` missing or key mismatch → **denominator treated as remaining+used** (X3-3). | 401 (memory note: 401 without the CSRF header) → AuthError |
| **Suno** (`suno-watch.ts` → `suno.ts`) | content script returns `false`, retries at 5 s and 20 s, then silent; no auth state exists for Suno | `!res.ok` → silent, next 4-minute tick | caught → silent | **`{}` → 0%, "Credits", plan "Suno", reset now+30d, stored and bridged** (X3-1) | no `__session` cookie → silent; old snapshot shown indefinitely |
| **Udio** (`udio.ts`) | AuthError | backoff | `res.json()` throws → generic | `data` missing → throws "unexpected response shape" → generic, kept. **Good.** | 401 → AuthError. A `200 {data:null}` → generic, not auth. |
| **ElevenLabs** (`elevenlabs.ts`, `elevenlabs-grab.ts`) | AuthError → unauthenticated, kept. **The token is never cleared and is retried every 10 min forever** (X3-4). | backoff | generic | **`{}` → 0%, "Credits", plan "ElevenLabs"** (X3-1) | Firebase ID tokens last ~1 h. Once the elevenlabs.io tab closes, readings freeze within the hour, with only the "Updated" age to show it (X3-4). |
| **Leonardo fallback** (`leonardo.ts`) | AuthError (`/me` key path; GraphQL) | backoff | generic | GraphQL `data.user_details` empty or `errors[]` → **"0 tokens left", marked authenticated, renewal tracked with balance 0** (D6). The `/me` key path with `user_details:[]` gives the same "0 tokens left". | `get-session` → null → **falls back to captured creds forever** (X3-4). The API is Hasura (`_eq` filter); Hasura is reported to return **HTTP 200 + `errors:[{code:"invalid-jwt"}]`** for expired JWTs ([SuperTokens community thread](https://community.supertokens.com/t/22950028/good-morning-from-sweden-i-am-using-a-setup-of-supertokens-c); [hasura/graphql-engine#4525](https://github.com/hasura/graphql-engine/issues/4525)), which makes D6 likely rather than merely possible. |

Probe output (`probe/mj.ts`), with Midjourney Standard, 27M of 54M used:

- with `plans[]`: 50%, "7h 30m of 15h"
- without `plans[]`: **33%, "7h 30m of 22h 30m"**
- with `plan_start` in seconds: reset **2026-12-21T18:02Z**, a meaningless day

`{}` bodies produce the 0% readings listed above.

---

## New findings

### X3-1: medium: an unexpected 200 body becomes a confident "0% used" reading, and it is bridged to the Mac

- **Builds:** all.
- **Where:**
  - `grok.ts:344-379` (`mapToSnapshot`, `num()` → 0)
  - `midjourney.ts:107-162`
  - `suno.ts:114-150` plus `background.ts:221-235` (stored even when `toRenewalPoll` returns null)
  - `elevenlabs.ts:141-172`
  - `leonardo.ts:211-237, 289-323`
- **What's wrong:** these mappers turn every missing field into 0 and return a normal snapshot (`estimated:false`). The poller then marks the provider authenticated, clears backoff, updates the badge and schedules a bridge send. So a renamed field, an empty object or a JSON error body is shown, on the popup, the badge, the Mac rings and the widgets, as a fresh "0% used".
  - Udio and Perplexity throw on a bad shape instead, which is the right behaviour.
- **Scenario:** Grok renames `remainingQueries`. Every user then sees "0 of 0 left · 0%" as a live reading, and Mac notifications never fire because usage looks like 0.
- **How checked:** I read the code, and ran the real mappers on `{}` (probe output above).
- **Fix:** have each mapper require the fields that carry its meaning:
  - Grok: `totalQueries > 0`
  - ElevenLabs: `character_limit`
  - Suno: `total_credits_left` or `monthly_limit`
  - Midjourney: `userData`
  - Leonardo: a `user_details[0]`

  Otherwise throw a `ShapeError`. Pollers treat it like a generic failure: keep the old snapshot and its `capturedAt`, and record `*Auth = 'error'`.
- **Tests to add:** per reader, "`{}` body throws ShapeError", and a `background` test "ShapeError keeps the previous snapshot and does not bridge".

### X3-2: medium (Safari only): no site access looks like "not signed in", and nothing asks for access

- **Builds:** Safari.
- **Where:**
  - `manifest.json` `host_permissions`
  - no use of `permissions.*` anywhere in `src/`
  - `popup/components/EmptyState.tsx:36-53` ("Sign in to claude.ai to see it here")
  - `SafariExtensionStatus.swift:65-73`
- **What's wrong:** Safari grants host access per site from the toolbar popover. BCD says content scripts don't run until then, and its prompt offers "Allow for One Day". Until access is granted, or after a one-day grant lapses:
  - the service-worker reads fail as generic errors
  - the content-script readers never run
  - the popup tells a signed-in user to "Sign in"
  - the wrapper says "Tokenomics is on."
- **Scenario:** a user enables the extension and picks "Allow for One Day" on claude.ai. The next day Claude stops updating. The popup shows the old numbers with "Updated 20h ago", or "Sign in to claude.ai" on a fresh install. Nothing says "allow access".
- **How checked:** I read the code against BCD's `content_scripts` and `permissions.request` notes for Safari. The runtime behaviour needs a live check.
- **Fix:**
  1. In the popup, `browser.permissions.contains({origins:[…]})` per provider. On false, show "Allow Tokenomics on claude.ai" with a button that calls `permissions.request` (Safari 14+). Do it inside the click handler so the user gesture counts.
  2. Mention the "Always Allow" choice in the wrapper copy.
- **Test to add:** popup-logic "provider without host permission shows the allow state, not sign-in", using an injected `hasHostAccess` map.

### X3-3: low-medium: Midjourney's denominator and reset date depend on unverified field meanings

- **Builds:** all.
- **Where:** `midjourney.ts:119-128` (denominator), `199-222` (reset).
- **What's wrong:**
  1. **Inconsistent meaning of `period_credits`.** With `plans[]` the denominator is the plan allocation. Without it, or when `subscription.key` doesn't match a catalog key (`plan_type` is preferred, so `standard_monthly` or similar won't match), it is `period_credits + used`, which treats `period_credits` as *remaining*. The unit tests treat it as the *total* (54M with 27M used = 50%). The two paths give 50% vs **33%** for the same account.
  2. **Unit guess.** `next_period_at` and `plan_start` are assumed to be milliseconds. If either is in seconds, `c > now` fails and `plan_start` resolves to a 1970 date rolled forward, giving a confident but wrong reset day (probe: 2026-12-21T18:02Z).
  3. **Sliding reset.** The last fallback is `updated + 30d`. If `updated` changes on every generation, the reset is always "~30 days from your last image".
- **Scenario:** a Pro subscriber whose `subscription.key` doesn't match the catalog sees "33% · 7h 30m of 22h 30m" instead of 50%, and a reset day that moves.
- **How checked:** read the code and ran the probe. The field meanings themselves need a real subscribed response (the only saved response is a trial account).
- **Fix:**
  - Capture one active-subscription `/api/user-account` response as a fixture.
  - Settle what `period_credits` means and use one formula.
  - Normalize seconds vs ms (`v < 1e12 ? v*1000 : v`).
  - Drop the `updated` fallback in favour of "reset unknown", using the D10 `nextMonthlyReset` fix for `plan_start`.
- **Tests to add:** `midjourney.test.ts` "same account with and without plans[] gives the same utilization", "plan_start in seconds", and "no reset fields → no sliding reset".

### X3-4: low: dead captured credentials are kept and retried forever

- **Builds:** all.
- **Where:**
  - `background.ts:448-488` (ElevenLabs), `610-655` (Leonardo)
  - `storage.ts`: `setElevenLabsFirebaseToken`, `setLeonardoCredentials` (no clear on AuthError)
- **What's wrong:** on `AuthError` the pollers only set `*Auth = 'unauthenticated'`. The expired token stays in `storage.local` (unencrypted, per the README), and every 10-minute alarm re-sends it.
  - ElevenLabs Firebase tokens live about an hour, so ElevenLabs readings stop within roughly an hour of closing the elevenlabs.io tab. The UI hints at that only through the "Updated Xh ago" age.
  - For Leonardo, the same stale credentials feed D6.
- **Scenario:** a user visits elevenlabs.io once. From then on the extension sends a 401 to `api.us.elevenlabs.io` 144 times a day, indefinitely. The popup shows the frozen numbers.
- **How checked:** read the code.
- **Fix:**
  - On `AuthError` from a captured credential, delete it and skip polling until a new one arrives from the content script.
  - Consider a sublabel such as "Open elevenlabs.io to refresh".
- **Test to add:** background test "AuthError with a captured token removes the token and the next alarm makes no request".

### X3-5: low: Refresh shows nothing when it fails, and stops spinning early

- **Builds:** all.
- **Where:** `background.ts:301-340` (`Promise.all` over 8 pollers), `popup/popup.tsx:387-404` (`REFRESH_FAILED` and `REFRESH_BACKOFF` only go to `console.warn`).
- **What's wrong:**
  - The first generic failure rejects the `Promise.all`. Examples: a Udio `{data:null}`, a Safari site without access, a network hiccup. The spinner then stops while the other polls are still running.
  - The user gets no message, including for "all providers rate-limited until 14:05".
- **Scenario:** the user taps Refresh. The spinner stops at once, the numbers don't change, and nothing explains why.
- **How checked:** read the code.
- **Fix:** use `Promise.allSettled`; return the per-provider results; show a one-line note in the footer ("Couldn't refresh Udio" / "Rate-limited until 14:05").
- **Test to add:** a background test "one poller failing still completes the others and reports which failed". This needs the pollers injected.

### X3-6: low: the Mac app sends Edge (and Firefox/Orion) users to the Chrome Web Store

- **Builds:** Edge, and other non-Chromium browsers.
- **Where:** `BrowserExtensionConnector.swift:47-52, 350` (default browser is either "Safari" or "other"), `:279`.
- **What's wrong:**
  - An Edge-default user lands on the Chrome Web Store. Installing there needs Edge's "Allow extensions from other stores" prompt, and gives the Chrome ID and version.
  - Edge users are therefore split across two IDs and two update channels (1.1.5 via the Chrome Web Store, 1.1.2 via Add-ons).
  - A Firefox or Orion default user gets a page they can't install from, and the connector keeps polling for a heartbeat that never comes.
  - The memory notes say the Edge store link is planned for 2.10.6; this records the Firefox half too.
- **How checked:** read the code.
- **Fix:** detect `com.microsoft.edgemac*` → Edge Add-ons URL. For anything that isn't Chromium or Safari, show "Tokenomics' extension works in Chrome, Edge, Brave and Safari" instead of opening a store.
- **Test to add:** `BrowserExtensionConnectorTests` with the stub detector extended to return a bundle ID: "Edge → Add-ons URL", "Firefox → no store opened".

### X3-7: low: D4 also affects Leonardo on Safari 17

- **Builds:** Safari 17 (macOS 14 without the Safari 18 update).
- **Where:** `manifest.json:61-66` (`leonardo-main.js`, `world: MAIN`).
- **What's wrong:** round 2's D4 named only Gemini. On Safari 17, `leonardo-main` runs in the isolated world, where its `fetch` hook sees none of the page's requests, so no credentials are captured. The `get-session` service-worker path still works if cookies reach it.
- **How checked:** BCD `content_scripts.world`: Safari 18.
- **Fix:** same as D4 (require Safari 18, or detect and say so). Also update the `build.mjs:98-104` comment.
- **Test to add:** none in node; manual QA on Safari 17.

### X3-8: low: the Safari wrapper's status can mislead

- **Builds:** Safari.
- **Where:** `SafariExtensionStatus.swift:62-94`, `ContentView.swift:19-24, 76-84`.
- **What's wrong:**
  1. A `getStateOfSafariExtension` error is shown as "Turn on Tokenomics in Safari".
  2. The state doesn't reflect Safari profiles, private windows or per-site access (Apple forums threads 736197 and 811694 report no API for those on macOS), so "Tokenomics is on." can show while nothing is read.
  3. "Last synced" is `ext-side.json` `updatedAt`, which the 1-minute heartbeat bumps even with no consent and no site read (D8). It says "synced" when nothing was synced.
  4. The "Waiting for your first visit to a supported site" copy implies the visit drives it. On macOS 14/15 the message never goes away (C1).
- **How checked:** read the code.
- **Fix:**
  - Show "synced" only when `ext-side.json` has at least one snapshot, using the newest `capturedAt`.
  - Treat an error as `.unknown`, with neutral copy.
  - Add one line about allowing sites.
- **Test to add:** a unit test of a pure `freshnessText(extSide:)` that returns "waiting" when snapshots are empty even if `updatedAt` is recent.

### X3-9: info: build notes that are out of date

- **Builds:** Safari.
- **Where:** `build.mjs:7-9, 62-66, 98-104`; `manifest.json` icons.
- **What's out of date:**
  - The comments say Safari doesn't support module service workers (it has since 16.4) and that `world: MAIN` is "ignored harmlessly" (true only on Safari 17, where it breaks the reader).
  - `setBadgeBackgroundColor` is a no-op on Safari, so the Safari badge colour won't match the design.
  - There are no 48/96 px icons for Safari Settings.
- **Fix:** correct the comments; optionally add 48/96/256 icons.
- **Test:** none.

---

## Needs a live check by the owner

Each item is one observation.

1. **C1:** on a macOS 15 (or 14) VM, run `/private/tmp/claude-501/-Users-jarvis-projects-Tokenomics/1ef15346-346c-42e8-b0de-4792676cfc4e/scratchpad/audit-r3-ext/swift/iso3` (or recompile `iso3.swift` there). Does the line for `2026-12-04T14:56:03.222Z` print `reject`?
2. **C1, end to end:** on that VM, with Tokenomics 2.10.5 and the Chrome extension installed, does `~/Library/Logs/Tokenomics/bridge.log` show `ERROR: decode failed` after a minute?
3. **C1, Safari:** on the same VM, does the "Tokenomics for Safari" window still say "Waiting for your first visit to a supported site." after visiting claude.ai signed in?
4. **X3-2:** in Safari, choose "Allow for One Day" for claude.ai only. The next day, does the Claude tab stop updating with no prompt?
5. **X3-2:** in Safari, before granting any site, does the Claude tab say "Sign in to claude.ai" while you are signed in?
6. **Safari cookies:** with claude.ai granted "Always Allow", does the Claude reading update within 5 minutes without a claude.ai tab open? This shows whether service-worker `credentials:'include'` carries cookies under ITP.
7. **Safari alarms:** quit Safari, reopen it, and don't open the popup. Does any reading's "Updated" time move within 10 minutes? This shows whether alarms survive and `onStartup` fires.
8. **Safari native messaging:** in Safari's Web Inspector for the extension's service worker, after a heartbeat, is `bridgeState.status` last entry "Bridge ok — Mac app 1.1.5"? A missing entry means the `chrome.runtime.sendNativeMessage` callback form isn't delivering.
9. **X3-8:** in a second Safari profile where the extension is off, does the wrapper still say "Tokenomics is on."?
10. **Grok signed out:** in a throwaway Chromium profile with no grok.com login, does `POST https://grok.com/rest/rate-limits` return 401, or 200 with an anonymous quota?
11. **D6 (Leonardo):** with a throwaway Leonardo account in the test Chromium profile, does `api.leonardo.ai/v1/graphql` with an expired token return HTTP 200 with `errors[0].extensions.code = "invalid-jwt"`?
12. **X3-3 (Midjourney):** on a subscribed account, in `/api/user-account`, is `userData.period_credits` the remaining or the total, and are `plan_start` and `next_period_at` in seconds or milliseconds?
13. **X3-3:** on a subscribed Midjourney account, does `userData.updated` change after generating one image?
14. **X3-4 (ElevenLabs):** close every elevenlabs.io tab. One hour later, does the service-worker console show `elevenlabs not signed in` on each 10-minute alarm?
15. **CD2-3:** in Edge Partner Center, is 1.1.5 submitted and in review, or was it never submitted?
