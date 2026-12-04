# Bug audit, round 2: bridge (C) and extension (D), checked adversarially, plus the seams between them

Branch `fix/bug-audit` at `f5745b2`. This was a read-only audit: no source files were changed and no tests were added to the repo.

**What was run.** Scratch work lives in `/private/tmp/claude-501/-Users-jarvis-projects-Tokenomics/1ef15346-346c-42e8-b0de-4792676cfc4e/scratchpad/audit-r2-cd/`.

- **`iso.swift`**: `JSONDecoder` `.iso8601`, `ISO8601DateFormatter` and `Date.ISO8601FormatStyle` run against fractional-second strings on this Mac (macOS 27.2.1, `-target arm64-apple-macos14.0`).
- **`swift/drive`**: built from the repo's own `BridgeWireTypes.swift`, `BridgeCore.swift` and `ProviderVisibilitySetting.swift`. It decodes a request the real `bridge.ts` produced, then runs `BridgeMerger.merge`, `writeExtSideState` and `BridgeResponseComposer.compose` against a temporary folder.
  - I did not run the real host binary. `FileManager.homeDirectoryForCurrentUser` ignores `HOME` (checked), so the host would have touched the real `~/Library/Application Support/Tokenomics/Bridge`.
- **`ext/r2.test.ts` and `ext/d8.test.ts`**: these run the real `extension/src/bridge.ts` with the repo's `__mocks__/chrome.ts`. They are bundled by esbuild into the scratchpad and run with `node --test`. They reproduce C2, C4, C5, C6 and the D8 bridge refill.
- **`sf/`**: a blobless clone of `swiftlang/swift-foundation`, used to read the ISO 8601 parser history.
  - I also tried to build swift-foundation 6.1 locally to run its `JSONDecoder`. The permission classifier blocked it, so C1 rests on reading the source, not on running Foundation 6.1.
- **Public lookups only:**
  - unauthenticated `curl -I` of chatgpt.com, gemini.google.com, suno.com and elevenlabs.io headers
  - the Chrome Web Store and Edge Add-ons public listing endpoints
  - the iTunes lookup API
  - MDN browser-compat-data (BCD)
  - the swift-foundation sources

No real accounts, no real bridge files, no browser profile and no installed app were touched.

---

## Verdict table

| ID | Verdict | Final severity | Builds | One-line reason |
|---|---|---|---|---|
| C1 | **CONFIRMED** (source-proven, not run on 14/15) | **critical** | Chrome, Edge, Safari, on macOS 14 and 15 | `.iso8601` only started accepting fractional seconds in swift-foundation 6.2 (macOS 26). Every request carries `toISOString()` dates with milliseconds, so the host fails "decode failed" on every exchange. |
| C2 | **CONFIRMED** (reproduced) | **high** | all | `doSend` never reads `response.ok`. A real `ok:false` reply is logged as "Bridge ok" and sets `lastSuccessAt`. |
| C3 | **CONFIRMED** (one sub-claim refuted) | medium | Chrome/Edge (app quit), Safari (no menu-bar app) | Both hosts answer `ok:true` from files on disk, with no liveness check. The Safari "version" mix-up is real but not user-visible: the banner never shows a version. |
| C4 | **CONFIRMED** (extension half reproduced) | medium | all | The Mac never clears a native snapshot on error, and the extension merge never removes one. A disconnected Copilot or Cursor tab lingers in the popup forever. |
| C5 | **CONFIRMED** (reproduced) | low | all | `"…05Z" > "…05.900Z"` as strings. The Mac also truncates to whole seconds, so a same-second toggle can be reverted. |
| C6 | **CONFIRMED** (reproduced) | low | all | Single-flight returns the in-flight promise. A snapshot written during a send waits for the next trigger (at most 60 s). |
| C7 | **CONFIRMED** (paths absent); Arc path NEEDS-LIVE-CHECK | low | Chromium, Chrome Dev, Edge Beta/Dev/Canary, Brave Beta/Nightly | No manifest is written to those folders, so the popup says "Get the Mac app" there. |
| C8 | **CONFIRMED** | low (security) | Chrome/Edge/Brave… with developer mode | The dev ID `gcjaebikgcbccgbnbcimccflcgoeefio` comes from the public `key` in `manifest.json` (re-derived here) and is allowed in every shipped build. |
| C9 | **CONFIRMED**, severity raised | **medium** (Edge today), low elsewhere | Edge (store is still on **1.1.2**), any Chrome or Safari user not yet on 1.1.5 | 1.1.2 and 1.1.4 act on every delivery of the command. Mac 2.10.5 re-delivers it for 5 minutes, so the extension re-polls all sites roughly every exchange. |
| D1 | **CONFIRMED**, severity lowered | medium | all | `*Auth` keys are written and never read. On the Mac, `WebPoolFreshness` already ages these readings correctly; the extension popup and badge don't. |
| D2 | **CONFIRMED** | medium | all | `formatTimeUntilReset` says "Resetting now", but the bar and the badge keep the old percentage. |
| D3 | **CONFIRMED** | low (users) / medium (store policy) | all | `gemini-main.ts` (MAIN world) fires the `jSf9Qc` batchexecute call on load, every 5 minutes and after every prompt, with no consent check. Only the relay checks consent. |
| D4 | **CONFIRMED** (mechanism) | low | Safari 17 on macOS 14 only | MDN BCD: `content_scripts.world` arrived in Safari 18 (WebKit bug 270748). Safari targets are `macOS 14.0`. The `build.mjs` comment is out of date. |
| D5 | **CONFIRMED** | low-medium | all | `updateBadge` never reads `providerVisibility` and isn't re-run when visibility changes. |
| D6 | **NEEDS-LIVE-CHECK** (mapping confirmed) | medium if it triggers | all | null `user_details` → "0 tokens left" → bogus renewal anchor is confirmed. Whether an expired captured token gets HTTP 200 with an `errors` array is not. |
| D7 | **NEEDS-LIVE-CHECK** (strong prior: blocked) | low | Chrome, Edge (Safari likely) | It injects an inline `<script>` via `textContent`. chatgpt.com enforces a nonce-only `script-src-elem` with `report-uri`. Separately, the MV3 isolated-world CSP disallows inline code. |
| D8 | **CONFIRMED** (refill reproduced) | low-medium | all | The badge stays unless `pinnedProvider` existed. The heartbeat refills `nativeSnapshots`, `providerVisibility`, `providerOrder` and `bridgeState` within a minute, without consent. |
| D9 | **CONFIRMED** | low | all | `SITE_ACTIVITY` → `poll*('manual')` skips backoff. ChatGPT has no backoff at all. |
| D10 | **CONFIRMED** (reproduced) | low | all | `setUTCMonth` overflow: Jan 31 + 1 month = Mar 3, Aug 31 + 1 month = Oct 1. |
| D11 | **CONFIRMED** (mechanism only) | info | all | The read-modify-write gap is a single storage round trip. It needs both polls to finish within the same few milliseconds. |
| D12 | **CONFIRMED** for Suno and ElevenLabs; mostly moot for Gemini | low | all | Timers are cleared on any `pagehide`. Gemini serves `no-store`, so it is usually not back/forward-cached; Suno and ElevenLabs are cacheable. |

**Counts:** 19 confirmed, 0 fully refuted (sub-claims refuted in C3 and D1), 2 needs-live-check (D6, D7).

**New in this round:** CD2-1 (medium), CD2-2 (medium), CD2-3 (medium, operational), CD2-4 (low, latent), CD2-5 (low, latent), CD2-6 (low).

---

## Part 1: details per finding

### C1: critical: on macOS 14 and 15 the bridge rejects every extension message

**What I found:**

- **Swift side:** `JSONDecoder.bridge` sets `dateDecodingStrategy = .iso8601` (`Tokenomics/Models/BridgeWireTypes.swift:121-127`). This one decoder is used by:
  - the NMH host (`TokenomicsBridge/main.swift:118`)
  - the Safari handler (`SafariWebExtensionHandler.swift:37`)
  - every file read (`BridgeCore.swift:335,372`, `WebCompanionService.swift:205`)
- **TS side:** every request carries millisecond dates.
  - `envelopeSentAt: new Date().toISOString()` (`bridge.ts:270`) is present even on an empty heartbeat, so **no request can avoid it**.
  - `capturedAt: new Date(ms).toISOString()` (`bridge.ts:165`).
  - Visibility stamps (`options-logic.ts`).
  - Claude's `resets_at` is passed through with microseconds (`claude-map.ts:184,201`; fixture `'2026-11-26T03:19:59.582303+00:00'`).
  - The real request captured from `bridge.ts`: `"envelopeSentAt":"2026-12-04T14:56:03.222Z","capturedAt":"2026-12-04T10:00:00.123Z"`.
- **This machine (macOS 27.2.1):** `JSONDecoder` `.iso8601` accepts `.123Z`, `.1Z` and `.123456Z`. `ISO8601DateFormatter()` with its defaults returns **nil** for all three, so the old formatter is strict even today.
- **How Foundation has implemented `.iso8601`:**
  - **Old overlay / corelibs:** `_iso8601Formatter = ISO8601DateFormatter()` with `formatOptions = .withInternetDateTime` ([swift-corelibs-foundation release/5.10, JSONEncoder.swift ~L1219](https://github.com/swiftlang/swift-corelibs-foundation/blob/release/5.10/Sources/Foundation/JSONEncoder.swift)). That rejects fractional seconds, as shown above.
  - **swift-foundation, from its first JSON commit (34c45c1, 2023-03-15) to today:** `.iso8601` decodes with `Date.ISO8601FormatStyle().parse(string)` ([JSONDecoder.swift](https://github.com/swiftlang/swift-foundation/blob/main/Sources/FoundationEssentials/JSON/JSONDecoder.swift)), so the outcome depends on that parser.
    - **2023 (macOS 14 era):** an ICU pattern with `parseLenient: false`, and no `SSS` unless `includingFractionalSeconds` is set (commit 2095f3c, `Date+ISO8601FormatStyle.swift` L143-146).
    - **Swift 6.0 / 6.1 (macOS 15):** a hand-written parser (fe6d097, 2024-04-01). It calls `expectCharacter(asciiPeriod)` only `if includingFractionalSeconds`, so with the default style a `.` where it expects the time zone fails. The tags `swift-6.0-RELEASE` and `swift-6.1-RELEASE` contain exactly this code.
    - **Swift 6.2:** the doc comment at `swift-6.2-RELEASE:Date+ISO8601FormatStyle.swift:55` reads: *"Before Swift 6.2, if true when parsing, fractional seconds must be present. If false when parsing, fractional seconds must not be present. After Swift 6.2, fractional seconds may be present in the String regardless of the setting of this property."* The change landed in 63cfcb9 ("ISO8601 DateComponents format style", #1209, 2025-04-04).
  - Swift 6.2 is the Foundation that shipped with macOS 26. So `.iso8601` rejects `….123Z` on macOS 14 and 15 and accepts it on macOS 26 and later.
- **Community reports match:** [mjtsai, "ISO8601DateFormatter and Fractional Seconds" (2024-09-23)](https://mjtsai.com/blog/2024/09/23/iso8601dateformatter-and-fractional-seconds) (including a 2025 comment that `.iso8601` "does not decode fractional seconds"), and [Swift Forums: ISO8601DateFormatter fails to parse a valid ISO-8601 date](https://forums.swift.org/t/iso8601dateformatter-fails-to-parse-a-valid-iso-8601-date/22999).
- **The repo already knows:** `GeminiProvider.swift:133` says *"Gemini timestamps include milliseconds … which the default .iso8601 strategy doesn't handle"*, and works around it with a custom strategy. Only the bridge decoder was left on plain `.iso8601`.

**End to end on macOS 14 or 15:**

1. Every `sendNativeMessage` reaches the host.
2. The host fails at `main.swift:117-121` and replies `ok:false, error:"decode failed: …"`.
3. Because of C2, the popup shows "Mac app connected".
4. `ext-side.json` is never written, so the Mac gets no web pools, and the onboarding "Connected" badge never turns on (`BrowserExtensionConnector` freshness check on `updatedAt`).
5. Safari behaves the same through `SafariWebExtensionHandler.swift:37`.
6. Native data never reaches the extension either, because the reply comes from the error path with `nativeSnapshots: []`.

**What is still unknown:**

1. **Apple's own OS builds were not run.** I could not run macOS 14 or 15 here, and building swift-foundation 6.1 locally was blocked. The evidence is the open-source code at the matching release tags plus the 6.2 doc comment that names the behaviour change. It is very strong but indirect.
2. **Backports:** whether Apple back-ported the lenient parser into a macOS 15.x point release. I found no evidence of that.
3. **macOS 14's exact path:** whether its system `JSONDecoder` was already the Swift one or the older overlay. Both paths are strict, so the verdict doesn't depend on it.

One `swift` run of `iso.swift` on a macOS 15 machine or VM would settle all three.

**Refined fix, in two independent halves (do both):**

- **Extension (fastest, and it repairs every Mac build already shipped, 2.10.5 included):** normalize every date on the wire to whole-second UTC. Use a helper that does `new Date(x).toISOString().replace(/\.\d+Z$/, 'Z')` and returns null when the value is unparseable. Apply it to:
  - `envelopeSentAt`
  - `capturedAt`
  - every window's `resetsAt` (this also covers CD2-1)
  - `lastChangedAt` for visibility and order

  This needs only an extension release (store review), not a Mac release.
- **Mac:** replace `.iso8601` in `JSONDecoder.bridge` with a `.custom` strategy. It should try `ISO8601DateFormatter` with `[.withInternetDateTime, .withFractionalSeconds]`, then `[.withInternetDateTime]`. The same pattern is already in `GeminiProvider.geminiDateStrategy` and `UsageService`; one shared helper would serve all three.

**Tests to add:**

- **Swift:** `BridgeWireTypesTests.testDecodesToISOStringDates` decodes a request with `"…00.123Z"`, `"…00.582303+00:00"` and `"…00Z"` through `JSONDecoder.bridge`. It must pass under the new strategy whatever macOS runs it. (With the old strategy it passes on macOS 26+ and would fail on 14 and 15, which is why the current suite is blind to C1.)
- **Swift:** `BridgeCoreTests.testDecoderAcceptsWhatBridgeTsEmits` uses a checked-in fixture captured from `bridge.ts`.
- **TS:** `bridge.test.ts` "every date on the wire matches `/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/`".

---

### C2: high: a host `ok:false` reply is reported as success

**Reproduced.** I fed `{ok:false, error:"decode failed: x"}` through the real `sendBridgeBatch`. The result: `bridgeState = {lastSuccessAt: <now>, status:[{level:"ok", message:"Bridge ok — Mac app 2.10.5"}]}`. `BridgeBanner.tsx:25` keys "connected" only off `lastSuccessAt`. No guard elsewhere: the popup and options pages never look at `ok` or `error`.

**Severity:** on its own, high. Together with C1 it hides a total outage from both the user and the developer. In the bridge's status ring, the "connection unstable" path (`status.slice(-5)` errors) is unreachable for host-side errors.

**Refined fix:** in `doSend`, after the `null` check, add `if (response.ok === false) { state.status = appendStatus(state.status, 'error', 'Mac bridge error: ' + (response.error ?? 'unknown')); await saveBridgeState(state); return response; }`.

- Don't touch `lastSuccessAt`, the merges or the commands.
- Consider "host reached but failing" as its own banner state ("Tokenomics on your Mac needs an update"), because the most likely real causes are version skew (CD2-4) and C1.

**Test to add:** `bridge.test.ts` "ok:false leaves lastSuccessAt unchanged and appends an error status", plus "ok:false does not merge settings or dispatch commands".

---

### C3: medium: "Mac app connected" without a running Mac app

**Confirmed:**

- `main.swift:162-168` and `SafariWebExtensionHandler.swift:80-85` compose `ok:true` from whatever `mac-side.json` holds. If the file is absent, `readMacSideState` returns nil, `nativeSnapshots: []` and still `ok:true` (`BridgeCore.swift:201,214`).
- **Chrome/Edge, app quit:** the helper still runs from the bundle, so the chip stays green indefinitely.
- **Safari only:** a user with only "Tokenomics for Safari" sees "Mac app connected" even though the menu-bar app was never installed.
- `MacSideState.updatedAt` changes only when the Mac writes, so it is no liveness signal today.

**Refuted sub-claim:** round 1 said the popup reads "Mac app connected — Mac app 1.1.5". `BridgeBanner.tsx` never renders a version, and `lastMacAppVersion` is used only in the status-ring message (`bridge.ts:346`). The Safari handler does report its own bundle's version (`SafariWebExtensionHandler.swift:124-126`), but users can't see it.

**Refined fix:**

1. The Mac app bumps a `heartbeatAt` in `mac-side.json` every 60 s while it runs. That is cheap: the exporter already debounces.
2. Both hosts add `macAppRunning: now - heartbeatAt < 180` to the reply. That is an optional new field, so no schema bump is needed.
3. The banner shows three states: "connected", "Mac app installed but not running", and the current note.
4. The Safari handler returns `macSide?.macAppVersion ?? "unknown"`, and the Chromium host can do the same.

**Tests to add:**

- `BridgeCoreTests.testComposeReportsMacNotRunningWhenHeartbeatStale`
- `BridgeBanner` logic test for the three states (pull the state choice into a pure function).

---

### C4: medium: disconnected native providers never leave the extension

**Confirmed both halves:**

- **Mac:** `UsageViewModel.swift:1156-1162` exports only on a successful fetch. `clearNativeSnapshot` is called only for bridge-sourced providers, never for `notAuthenticated`, `notInstalled` or `authExpired`.
- **Extension, reproduced:** after a reply with `nativeSnapshots: []`, `nativeSnapshots.copilot` is still there. `popup-logic.ts:149-160` shows native-only providers whenever a snapshot exists.
- **Effect:** only the "Updated Xh ago" footer hints at the problem (`SyncFooter.tsx`).

**Refined fix:**

- **Extension:** replace the stored map with the reply's set on every `ok:true` reply. Keep the "newer `capturedAt` wins" rule only within a single reply.
- **Mac:** in the `catch` branch of `fetchProviderUsage`, call `clearNativeSnapshot(provider:)` for `.notAuthenticated`, `.notInstalled` and `.authExpired`. Also clear it when the user disconnects or hides a provider in settings.

**Tests to add:**

- `bridge.test.ts` "native snapshot missing from an ok reply is removed".
- `UsageViewModel` test "notAuthenticated clears the exported native snapshot", using a stub exporter.

---

### C5: low: same-second visibility stamps compare wrongly

**Reproduced.** Local `{grok: enabled:false, "…10:00:05.900Z"}` and incoming `{grok: enabled:true, "…10:00:05Z"}` end up with `enabled:true`, so the extension's later change lost.

The Swift side then makes it consistent. The host writes `ext-side.json` and the reply in whole seconds (driver output: `"lastChangedAt":"2026-12-04T10:00:05Z"` for a `05.900Z` input). The Mac compares `Date`s: truncated file values on one side, precise in-memory values on the other.

It only matters when both sides change the same provider within one wall-clock second.

**Refined fix:** it disappears with the C1 extension-side fix, because every stamp becomes whole seconds. On a tie, keep the local value, as `newerOrder` does. Use `Date.parse()` comparisons, as `provider-order.ts` already does.

**Test to add:** `bridge.test.ts` "same-second stamps: local wins on tie".

---

### C6: low: a reading made during an in-flight send waits for the next trigger

**Reproduced.** A send was held in flight, a Grok snapshot was written, and `sendBridgeBatch('snapshot')` was called again. It returned the same promise, and the only request sent carried 0 snapshots. The next trigger is the 1-minute heartbeat (`background.ts:358`).

Same family: the options page imports its own copy of `bridge.ts` (`options-logic.ts:8`). A debounced send there is lost if the tab closes within 500 ms; the heartbeat covers it within a minute.

**Refined fix:** add a `dirty` flag. If `sendBridgeBatch` is called while a send is in flight, set the flag, and when the send finishes, run `doSend` once more.

**Test to add:** `bridge.test.ts` "a send requested while one is in flight triggers exactly one follow-up send carrying the new snapshot".

---

### C7: low: missing NativeMessagingHosts folders

**Confirmed absent** in `NMHManifestInstaller.swift:57-71`:

- `Chromium/`
- `Google/Chrome Dev/`
- `Microsoft Edge Beta|Dev|Canary/`
- `BraveSoftware/Brave-Browser-Beta|Nightly/`

Chromium on macOS looks for user-level host manifests in `<user-data-dir>/NativeMessagingHosts`, and the user-data folder names above are the channels' standard ones. Opera (`com.operasoftware.Opera`) and Vivaldi match their user-data folders.

**Arc is the open question:** its user data lives under `Arc/User Data`, so `Arc/NativeMessagingHosts` may be wrong. **NEEDS-LIVE-CHECK:** with the app installed, run `ls ~/Library/Application\ Support/Arc/User\ Data/NativeMessagingHosts` and check whether an Arc profile can reach the host.

**Fix:** add the channel folders. For Arc, write both `Arc/NativeMessagingHosts` and `Arc/User Data/NativeMessagingHosts` until it's verified.

**Test to add:** extend `NMHManifestInstallerTests` path list assertions.

---

### C8: low (security): the dev extension ID is allowed in production

**Confirmed.** I re-derived the ID from `src/manifest.json` `key`: sha256 → a–p gives `gcjaebikgcbccgbnbcimccflcgoeefio`. That is the third entry in `allowedOrigins`.

`build.mjs --store` removes `key` from store builds (`build.mjs:110-112`), but the origin stays allowed in every shipped Mac build. The precondition is developer mode plus an unpacked extension that copies the key.

**Fix:** use `#if DEBUG` around the dev origin.

**Test to add:** `NMHManifestInstallerTests.testReleaseOriginsExcludeDevID`. Make `allowedOrigins` a function of a build flag that the test can pass.

---

### C9: medium for Edge today: older extensions re-poll every site for 5 minutes after any Mac refresh

**Confirmed, and worse than round 1 thought:**

- **Edge store version:** the Edge Add-ons listing for `akeboakoapnlcliaebljgefnihpmohhk` reports **version 1.1.2** (the public `getproductdetailsbycrxid` endpoint). The Chrome Web Store listing reports 1.1.5.
- **The old handler:** `release/archive/tokenomics-edge-1.1.2.zip` and `tokenomics-chrome-1.1.4.zip` both act on every `refreshWebProviders` delivery (`refreshWebProvidersHandler && refreshWebProvidersHandler()`, no `lastBridgeRefresh`). The 1.1.5 zips do have the dedupe.
- **The Mac side:** 2.10.5 enqueues a dated command on:
  - Refresh
  - the widget ↻ button
  - the "Refresh Usage" Shortcuts intent (which a user can schedule)
  - the bridge refresh notification
- **The loop:** `BridgeResponseComposer` re-delivers the command for 5 minutes. On an old extension, each delivery runs `poll*('manual')` on 7 sites, bypassing backoff. Each resulting snapshot write schedules another exchange, which delivers the command again.
- **Result:** a loop with a period of a few seconds for 5 minutes, which can mean hundreds of requests per site per click.

**Fix:**

- **Operational, now:** get Edge onto 1.1.5. See CD2-3.
- **Mac side, belt and braces:** deliver a given `issuedAt` at most once per extension. The host can remember the last `issuedAt` handed out in `ext-side.json` and skip it after the first delivery. That also protects Safari users who haven't updated yet.

**Test to add:** `BridgeCoreTests.testCommandDeliveredOncePerIssuedAt`.

---

### D1: medium (was high): signed-out state never reaches the UI

**Confirmed:** `set*Auth('unauthenticated')` is written at `background.ts:380` and its siblings. A grep finds no reader of `get*Auth` outside `storage.ts`. The popup picks its empty state only from whether a snapshot exists, and `updateBadge` uses every stored snapshot.

**Why lowered:**

- On the **Mac** these readings already age correctly. `capturedAt` is never re-stamped by a failed poll, and `WebPoolFreshness.isUsable` drops a reading after its short window resets or after 48 h, with a "Last read Xh ago" note.
- In the **extension** the popup footer shows "Updated Xh ago".
- What remains wrong is mainly the **toolbar badge** (no age at all) and the popup bars.

**Fix:** keep round 1's fix, with one addition: also skip a snapshot whose `*Auth` is `unauthenticated` in `updateBadge`.

**Tests to add:** a popup-logic test "provider with unauthenticated auth shows sign-in state", and a badge test (pull `pickBadgeValue` out of `updateBadge` as a pure function).

### D2: medium: a window that has reset keeps its old percentage

**Confirmed** at `snapshot.ts:75-87`, `popup.tsx:89-110` and `background.ts` `updateBadge`.

The Mac already does the right thing (`WebCompanionProvider.map` drops a passed long window on stale readings, and `isUsable` drops the reading once the short window has reset). The extension should match it.

**Fix:** add a shared `effectiveUtilization(w, now)` that returns 0 when `resetsAt <= now`, and use it in the popup and the badge.

**Test to add:** `snapshot` test "utilization reads as 0 after resetsAt".

### D3: low for users / medium for store policy: the Gemini RPC runs before consent

**Confirmed:** `gemini-main.ts:150-217` calls `fetchAndPost` from `startWhenReady`, on the `StreamGenerate` activity hook and on a 5-minute interval, with no gate. Only `gemini-watch.ts:36` checks consent, after the read has happened.

`leonardo-main.ts` also installs its fetch hook before consent, but it only observes requests.

**Fix:** as round 1 proposed: ISOLATED `gemini-watch` posts `{tag, kind:'GO'}` once `hasConsent()` is true. MAIN waits for it before its first fetch, and stops on a `{kind:'STOP'}` sent when consent is removed (`storage.onChanged`).

**Test to add:** a unit test of a pure `shouldFetch(state)` helper in gemini-main. Manual check: with no consent, DevTools shows no `batchexecute?rpcids=jSf9Qc` on gemini.google.com.

### D4: low: Gemini can't read on Safari 17

**Confirmed:**

- **Compat data:** MDN BCD `webextensions/manifest/content_scripts.json` lists `world` with `safari: {"version_added": "18"}`, read live today. The WebKit change is [bug 270748 "Support `world` in `content_scripts` for Web Extension manifests"](https://bugs.webkit.org/show_bug.cgi?id=270748), filed March 2024 and fixed.
- **Targets:** `TokenomicsSafari` and `TokenomicsSafariExtension` both set `deploymentTarget macOS: "14.0"` (`project.yml:250-251, 347-348`).
- **Build comment:** `build.mjs:98-104` still says Safari "flags [world: MAIN] as unsupported … ignores harmlessly". That is true only on Safari 17.

**Why low:**

- Safari 18 has been offered to macOS 14 since September 2024.
- The app isn't publicly listed yet: the iTunes lookup for `com.robstout.tokenomics.safari` returns 0 results.

**Fix:**

- In `gemini-watch`, if no message from `gemini-main` arrives within 30 s on a signed-in page, show "Gemini needs Safari 18" in the popup, or set `LSMinimumSystemVersion` and require Safari 18.
- Correct the `build.mjs` comment.

**Test to add:** none practical in node. Add a manual QA step on a Safari 17 VM.

### D5: low-medium: the badge counts hidden providers

**Confirmed:** `updateBadge` has no visibility filter, and `storage.onChanged` re-runs it only on `pinnedProvider` (`background.ts:181-187`).

**Fix:** as round 1 proposed. Also re-run the badge on `providerVisibility` changes, which includes changes the Mac sends through the bridge.

**Test to add:** the pure `pickBadgeValue` test "hidden provider excluded".

### D6: NEEDS-LIVE-CHECK: Leonardo "0 tokens left" from a dead credential

**Confirmed in code:**

- `fetchUserDetails` returns `body.data?.user_details?.[0] ?? null` and ignores `errors` (`leonardo.ts:164-167`).
- `mapToSnapshot(null)` gives "0 tokens left" at 0%, plan "Leonardo".
- `pollLeonardo` then marks the account authenticated and calls `trackRenewal` with balance 0.
- The fallback credential comes from `getLeonardoCredentials()` (`background.ts:620`), and nothing ever clears it.
- The renewal anchor only shows when `tokenRenewalDate` is missing (`applyRenewal`: `renewalKnown` short-circuits), so the "resets in 30d" side effect is limited to accounts without a renewal date, such as Free.
- The bad reading is bridged, so the Mac shows "0 tokens left" as live.

**The single observation that settles it:** the HTTP status and body that `api.leonardo.ai/v1/graphql` returns for an expired captured token. Capture it from the test Chromium profile with a throwaway Leonardo account. Code and body 200 + `errors` means confirmed; 401 means refuted, because `AuthError` handles it.

**Fix if confirmed:** treat `errors[]`, or a missing `user_details[0]`, as `AuthError`; delete the captured credentials; and never call `trackRenewal` without data.

**Test to add:** `leonardo.test.ts` "graphql errors array throws AuthError".

### D7: NEEDS-LIVE-CHECK (strong prior that it's blocked): ChatGPT counter injection

**Confirmed:**

- **Injection method:** `chatgpt-watch.ts:23-29` builds an inline `<script>` with `textContent = code`. It is not `src=chrome.runtime.getURL(...)` and not a `world: "MAIN"` entry; the manifest has no MAIN entry for chatgpt.
- **Page CSP:** chatgpt.com today sends an *enforced* `content-security-policy` with `script-src` and `script-src-elem` set to a per-request nonce, `'self'` and fixed sha256/sha384 hashes. There is no `'unsafe-inline'`. It has `report-uri https://chatgpt.com/ces/v1/telemetry/intake?ddsource=csp-report…` and `report-to chatgpt-csp` (public `curl -I`, unauthenticated).
- **Extension-side CSP:** separately, MV3 gives content scripts' isolated world a strict CSP without `unsafe-inline`. Developers report that the MV2 `script.textContent` trick stops working under MV3 ([chromium-extensions: Inline scripts in manifest v3?](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/ib-hi7hPdW8); [Inline script execution in content scripts MV3](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/SSipRoXHzU4)).

Either rule is enough to block the script.

**Why it isn't marked CONFIRMED:** the memory note says "chatgpt.com doesn't [block injection]", and I didn't load the extension into a browser.

**The single observation:** in a throwaway Chromium profile with the unpacked `dist/` loaded, open chatgpt.com (logged out is enough) and check two things:

1. Does the console show "Refused to execute inline script…"?
2. Is `window.__tokenomics_chatgpt_msg__` undefined in the page's main world?

**Impact if blocked:**

- The exact reader is the primary path, so only the estimate fallback is affected; it stays at "0 of N msgs".
- Each page load sends a CSP report to OpenAI.

**Fix:** move `mainWorldPatch` into a `content/chatgpt-main.ts` declared with `"world": "MAIN"` (same pattern as Gemini), and match only `POST …/backend-api/conversation` exactly, not `/conversation/init`. Alternatively, drop the counter.

**Test to add:** a pure test of the URL matcher ("conversation/init is not a message").

### D8: low-medium: data delete leaves the badge and is refilled by the bridge

**Badge:** confirmed. `storage.local.clear()` fires `onChanged` with every removed key, but the listener only re-runs the badge for `pinnedProvider`.

**Write-back race:** confirmed. `hasConsent()` is checked before the fetch, never before `set*`.

**Bridge refill: reproduced.** On empty storage (the state right after clear), a single `sendBridgeBatch('heartbeat')` leaves `bridgeState, bridgeStatus, nativeSnapshots, pendingRequestedActions, providerOrder, providerVisibility` with `consent` still undefined.

- The heartbeat alarm skips the consent gate on purpose (`background.ts:168`), and so does the SW-boot `ping` (`background.ts:138`).
- The popup and options pages gate on consent, so nothing shows until the user agrees again.
- The cost: data from the Mac (native usage numbers) is stored in extension storage without consent, and the race above can carry a just-deleted web snapshot back to the Mac.

**Fix:**

- In the SW `onChanged`: when `consent` is removed, clear the badge.
- Gate `sendBridgeBatch` on consent, with one exception: a consent-less ping that sends no snapshots and stores nothing from the reply.
- Re-check `hasConsent()` immediately before each `set*Snapshot`.

**Tests to add:** `bridge.test.ts` "without consent the reply's nativeSnapshots/settings are not stored", and a background test "consent removal clears badge".

### D9: low: site activity bypasses backoff

**Confirmed:** `background.ts:239-252`.

`watchActivity` resets its timers on each matching request, so a burst collapses to three calls 5 s, 30 s and 90 s after the last send, not three per message.

**Fix:** as round 1 proposed: add an `'activity'` trigger that respects backoff.

**Test to add:** a background test "activity poll skipped while backed off" (needs `pollClaude` dependency injection, or test `shouldPoll(trigger, backoff, now)`).

### D10: low: Midjourney month overflow

**Reproduced in node:** Jan 31 + 1 month gives `2026-03-03T12:00Z`, and Aug 31 + 1 month gives `2026-10-01T12:00Z`.

This path is live: the memory note says the explicit period fields are unconfirmed for active subscriptions, so the `plan_start` fallback is likely the one in use.

**Fix:** `return new Date(nextMonthlyReset(start, now)).getTime()`.

**Test to add:** `midjourney.test.ts` "plan_start on the 31st resets on the last day of a shorter month".

### D11: info: plan-cache read-modify-write

**Mechanism confirmed** in `storage.ts:353-358`. The race needs both polls' `setPlanCache` calls to interleave within one `storage.local.get` round trip, after network fetches of different lengths, and the cost is one extra plan lookup. Fix opportunistically (per-provider keys). No test needed.

### D12: low: back/forward cache stops the in-page timers

**Confirmed** for `suno-watch.ts` and `elevenlabs-grab.ts`: their pages serve `cache-control: public, max-age=0` and `s-maxage=…`, so they are back/forward-cacheable.

gemini.google.com serves `no-store`, which Chrome historically excludes from the back/forward cache. So D12 rarely hits Gemini.

**Fix:** as round 1 proposed: clear the timers on `pagehide` only when `!e.persisted`, and restart them on `pageshow` when `e.persisted`.

**Test to add:** none in node. This is a manual check: go back to a Suno tab and confirm the 4-minute refresh fires.

---

## Part 2: seams

### (a) The wire format end to end

| Field | Extension writes | Swift decodes | Risk |
|---|---|---|---|
| `envelopeSentAt`, `capturedAt` | `toISOString()` (ms) | `Date` via `.iso8601` | **C1** |
| `resetsAt` (each window) | passed through from the provider or `toISOString()`. `hasValidReset` = JS `Date` parse | `Date`, required | **CD2-1**: JS accepts formats Swift rejects |
| `utilization`, `windowDurationSec` | numbers; `NaN` or `Infinity` serialize to `null` | `Double`, required | **CD2-1**: one non-finite number fails the whole batch. Readers spot-checked: all clamp. No guard at the wire. |
| `planLabel` | string (typed) | `String`, required | `null` would fail the whole batch (driver: `valueNotFound`); no reader produces it today |
| `longWindow` | `null` or object | `Optional` | OK; a missing key also decodes (driver) |
| `estimated`, `extraWindows`, `credits`, `sublabelOverride`, `showsResetWithOverride`, `providerOrder`, `issuedAt` | optional | optional | OK both directions |
| `requestedActions.refreshNativeProviders` | read from `pendingRequestedActions`, **which nothing writes** | optional | dead code (round 1 was right). `doSend` writes `pendingRequestedActions: {}` on every send, even after a data delete |
| unknown fields | n/a | ignored by `Codable` | OK (driver: extra top-level and per-snapshot keys decode) |
| unknown provider ids | any string | kept as a dictionary key in `ext-side.json`; the Mac filters with `ProviderId(rawValue:)` | bounded, OK |
| Reply: `settings`, `error` | n/a | Swift omits nil optionals | the extension uses `??`, OK |
| Reply dates | Swift writes whole seconds | the extension compares strings | **C5** |

**Schema-version bumps:**

- **New extension (v2) with an old Mac app:** the host rejects `schemaVersion > 1` outright, even if the change is additive and would decode fine (`main.swift:126-129`, `SafariWebExtensionHandler.swift:44-47`). With C2, that is a silent total outage. See **CD2-4**.
- **Old extension with a new Mac app (v2):** works as long as every new request field is optional. The extension never reads `response.bridgeSchemaVersion`, so a v2 reply shape change would go unnoticed.
- **Safari:** the Safari handler (Mac App Store app, versioned 1.1.x) and the menu-bar app (Developer ID, 2.10.x) are separately versioned readers and writers of the same App Group files. See **CD2-5**.

### (b) What the Mac shows when the extension goes away

- **Extension removed or browser closed:** `ext-side.json` stays. `WebPoolFreshness` shows the last reading as "Last read Xh ago" for up to 48 h, and drops it as soon as its short window resets. That is reasonable and documented in code (`WebCompanionProvider.swift:114-161`). Notifications are suppressed for stale readings (`UsageViewModel.swift:1143`).
- **"Stop reading and delete my data":** the Mac is not told. The web readings already bridged keep showing for up to 48 h. See **CD2-2**.
- **Two browsers, different numbers for one provider:**
  - Chrome and Edge share one `ext-side.json`. The host's `BridgeMerger.merge` keeps whichever `capturedAt` is newer.
  - Chromium vs Safari are combined the same way by `BridgeMerger.combine`.
  - Same account: harmless. Different accounts (for example work Chrome, personal Safari): the Mac flips between the two readings on each poll. See **CD2-6**.
- **Signed out in the browser:** the extension keeps the old snapshot and its old `capturedAt` (D1), so the Mac correctly marks it stale. That half of D1 is fine on the Mac.

### (c) Version and ID consistency

| Place | Value | OK? |
|---|---|---|
| `extension/src/manifest.json` | 1.1.5 | ✓ |
| `extension/package.json` | 1.1.5 | ✓ |
| `project.yml` TokenomicsSafari / SafariExtension | 1.1.5 (5), macOS 14.0 | ✓ matches |
| `build.mjs` zip name | `release/tokenomics-chrome-<manifest version>.zip` (the Edge zip is a byte-identical copy) | ✓ |
| Chrome Web Store, live | 1.1.5, ID `nolficmmhjkgmoclepbclpmefilhlejl` | ✓ matches allowed_origins and `BrowserExtensionConnector.webStoreURL` |
| Edge Add-ons, live | **1.1.2**, ID `akeboakoapnlcliaebljgefnihpmohhk` | ID ✓, **version 3 behind** (CD2-3) |
| Dev key → ID | `gcjaebikgcbccgbnbcimccflcgoeefio` | ✓ (C8) |
| NMH host name | `com.tokenomics.bridge`, same in TS and Swift | ✓ |
| NMH `path` | `<App>.app/Contents/Helpers/TokenomicsBridge`. `macAppVersion()` walks up 3 levels to the `.app` | ✓ |
| App Group id | `group.com.robstout.tokenomics` in all 4 entitlements; main app carries the "Tokenomics Developer ID" provisioning profile | ✓ (this also answers round 1's macOS 15 TCC question: the group is authorized by profile, so no prompt is expected) |
| `CLAUDE.md` "Current version: 2.9.0 (build 64)" | `project.yml` says 2.10.5 (73) | docs drift only |
| Safari App Store link | `BrowserExtensionConnector.appStoreURL` still points at `trytokenomics.com/help/browsers` (TODO) | known, pending (2.10.6) |

### (d) Round 1 "not covered" items settled by reading code

- **Extension tests and typecheck:** baseline 315/315 and clean, per progress.md. My scratch tests ran the real `bridge.ts`.
- **App Group TCC on macOS 15+:** the main app is entitled to the group with a provisioning profile (see the table above), so code-wise this is settled. The live check is only to confirm no prompt appears on a fresh macOS 15 account.
- **Dead code:** `refreshNativeProviders` and `onRefreshRequested` are confirmed dead (nothing writes `pendingRequestedActions`). `tokenomicsBridgeRefreshRequested` is live: posted by the widget link, the intent and the TokenomicsApp hook.
- **The options page's debounced send may die with the page:** confirmed; it's part of C6. The heartbeat covers it within 60 s.
- **Grok `/rest/rate-limits` signed out, Midjourney `plans[]`, Safari credentials/ITP:** still need live checks.
- **Popup pace with native `windowDuration 0`** (Copilot unlimited, Cursor non-weekly): guarded by `computePace`'s `windowDurationSec <= 0` check. Not a bug.

---

## New findings

### CD2-1: medium: one date or number the Mac can't parse drops every provider in the batch, on every macOS

**Where:** `extension/src/bridge.ts:140-160` (`hasValidReset`, `toBridgeSnapshotSafe`) vs `BridgeWireTypes.swift` (`resetsAt: Date`, `utilization: Double`, `planLabel: String`, all required).

**What's wrong:** `hasValidReset` asks JavaScript's `new Date(r)` whether a reset string is valid. JS accepts many strings that Swift's `.iso8601` rejects even on macOS 27. Reproduced with the scratch driver, which decodes a request made by the real `bridge.ts`. Every one of these failed with "Expected date string to be ISO8601-formatted" for the **whole request**:

- `"2026-12-07"` (date only)
- `"2026-12-07T06:00:00"` (no zone)
- `"Mon, 07 Dec 2026 06:00:00 GMT"`
- `"2026-12-07 06:00:00Z"`
- 10-digit fractions

Separately, `toBridgeWindow` divides `utilization` by 100 without checking that it's finite. `NaN` or `Infinity` becomes JSON `null`, and the driver shows that fails the whole request too (`valueNotFound … utilization`).

Today's passthroughs (Claude `resets_at`, Perplexity `reset_date`) carry a zone, and the readers I checked clamp their numbers, so this is latent. But one provider changing its date format (say, Perplexity sending a date-only `reset_date`) would silently cut off **all ten** web pools from the Mac. Because of C2, the extension would still say "connected".

**Fix:**

- Have `toBridgeSnapshotSafe` normalize every `resetsAt` through `new Date(r)` → whole-second `toISOString()`. This is the same helper as the C1 fix.
- Drop any window whose `utilization` or `windowDurationSec` is not finite.
- On the Swift side, consider decoding `snapshots` element by element (a lossy array wrapper), so one bad snapshot can't sink the rest.

**Tests to add:**

- `bridge.test.ts` "date-only / zone-less resetsAt is normalized to a full UTC timestamp".
- `bridge.test.ts` "NaN utilization drops that window, not the batch".
- Swift `BridgeWireTypesTests` "one undecodable snapshot does not reject the request" (if the lossy decode is adopted).

**Confidence:** high on the mechanism (reproduced). The trigger depends on provider APIs.

### CD2-2: medium: "Stop reading and delete my data" doesn't reach the Mac

**Where:** `storage.ts:104-106` (`revokeConsentAndClear` = `storage.local.clear()` only), `options.tsx` ("deletes everything it has stored"), `BridgeCore.swift:113-152` (the merge never removes keys), `WebCompanionProvider.swift:127-161` (48 h retention).

**What's wrong:** the web readings already bridged stay in `ext-side.json`. After the user deletes their data, the Mac popover, menu-bar rings and widgets keep showing their ChatGPT, Grok and other numbers as "Last read Xh ago" for up to 48 hours, or until each window resets. Nothing in the wire format can say "forget provider X".

The consent copy promises the extension deletes what *it* stored, and the bridged copy is arguably the Mac's. Still, a user who just pressed "delete my data" will see their numbers on the Mac and reasonably conclude the delete didn't work. With D8, the next heartbeat also refills the extension's own storage from the Mac.

**Fix:**

- On revoke, send one final bridge request carrying a new optional `clearWebSnapshots: true`, before clearing storage. The hosts then drop `snapshots` from that source's `ext-side.json`.
- Older hosts ignore the field. That's acceptable, since retention still ends it within 48 h.
- Mention on the options page that the Mac app keeps its own copy until the next refresh.

**Tests to add:**

- `BridgeCoreTests.testClearWebSnapshotsEmptiesExtSide`
- an options-logic test "revoke sends clear before storage.clear"

**Confidence:** high (read only; the merge and retention code are unambiguous).

### CD2-3: medium (operational): the Edge Add-ons listing still serves 1.1.2

**Where:** the public Edge Add-ons endpoint for `akeboakoapnlcliaebljgefnihpmohhk` reports `version 1.1.2`. The Chrome Web Store shows 1.1.5, and the repo and `release/edge/tokenomics-edge-1.1.5.zip` are both 1.1.5.

**What's wrong:** Edge users run code from before 1.1.3, 1.1.4 and 1.1.5. That includes no refresh-command dedupe (C9: a 5-minute re-poll storm after every Mac refresh, with 2.10.5 live) and none of the endpoint fixes in 1.1.3 and 1.1.4. It also contradicts the go-live checklist's assumption that all stores are on 1.1.5.

**Fix:** check the Edge Partner Center submission status for 1.1.5 (it may be in review, or may not have been submitted), and add the Mac-side once-per-`issuedAt` guard (C9) so the Mac app isn't relying on every store being current.

**Test to add:** none (process). Add "verify the live version on each store's public listing" to the go-live checklist.

**Confidence:** high that the listing reports 1.1.2 today. Unknown whether 1.1.5 is pending.

### CD2-4: low (latent, becomes high on the first schema bump): the schema version check is one-way and fatal

**Where:** `TokenomicsBridge/main.swift:126-129`, `SafariWebExtensionHandler.swift:26,44-47`, `bridge.ts` (never reads `bridgeSchemaVersion`).

**What's wrong:** the host refuses any request with `schemaVersion > 1`, even when the newer request is purely additive and would decode fine (unknown keys are ignored; checked with the driver). Extensions auto-update within hours, while the Mac app updates on the user's schedule. So the day the extension bumps the version, every user with an older Mac app silently loses the bridge. Because of C2, the extension shows "connected" while that happens.

**Fix:**

- Only bump `schemaVersion` for breaking changes. Treat `schemaVersion` as "minimum the host must understand", and keep adding optional fields under v1.
- Have the host try to decode first, and reject only if decoding actually fails.
- Have the extension read `bridgeSchemaVersion` and fall back to the older shape when the Mac is behind.

**Test to add:** `BridgeCoreTests` "an additive v2 request with unknown fields is accepted".

**Confidence:** high on the mechanism.

### CD2-5: low (latent): the Safari handler and the menu-bar app version independently but share files with all-or-nothing decoding

**Where:**

- `SafariWebExtensionHandler.swift` (ships in the Mac App Store app, 1.1.x)
- `WebCompanionService.readFromDisk` and `MacSideStateExporter` (menu-bar app, 2.10.x)
- `BridgeMerger.merge`, which re-encodes `ext-side.json` from the handler's own copy of the structs

**What's wrong:** the Chromium host always ships inside the menu-bar app, so it matches the app's version. The Safari handler doesn't. Two failure modes:

1. If the menu-bar app adds a *required* field to `ExtSideState` or `BridgeSnapshot`, it fails to decode the older Safari handler's `ext-side.json`, and all Safari data disappears (logged, not shown to the user).
2. If the menu-bar app adds an *optional* field that the Safari extension also sends (say, a future `credits` variant), an older Safari handler decodes the request into its older struct and writes the field away. The Mac never sees it from Safari, though it does from Chrome.

The same holds the other way for `mac-side.json` (`readMacSideState` uses `try?`, so a mismatch means no native data and still `ok:true`).

**Fix:**

- Keep the "new fields are optional" rule: it's followed today, but nothing enforces it.
- Add fixture tests that decode files written by the previous release.
- Consider copying unknown keys through on merge instead of re-encoding from structs.

**Test to add:** `BridgeWireTypesTests.testDecodesPreviousReleaseFixtures`, with checked-in `ext-side.json` and `mac-side.json` from 2.10.5 and Safari 1.1.5.

**Confidence:** high on the mechanism. No live breakage today.

### CD2-6: low: two browsers signed into different accounts make a web pool flip

**Where:** `BridgeCore.swift:121-131` (host merge, shared by Chrome and Edge) and `166-179` (`combine`, Chromium vs Safari). Both pick the newest `capturedAt` per provider id.

**Scenario:** a user has ChatGPT Team in work Chrome and ChatGPT Plus in Safari. Each browser's poll overwrites the other's reading, so the Mac's ChatGPT ring and plan label alternate every few minutes. Notifications evaluate whichever one is current.

**Fix (product choice):**

- Option 1: key bridged snapshots by `provider` plus source, and let the Mac show the one from the browser the user last chose.
- Option 2: at minimum, prefer the reading whose `planLabel` matches the previous one, and flag the conflict in the popover.

**Test to add:** `BridgeCoreTests` "combine keeps per-source readings" (if option 1 is taken).

**Confidence:** high on the mechanism. Real-world frequency is unknown.

---

## Still not covered

- **C1 on a real macOS 14 or 15 machine:** one run of `iso.swift` from the scratchpad settles it. I could not build swift-foundation 6.1 locally (blocked by the permission classifier).
- **D6:** the HTTP status Leonardo returns for an expired captured token.
- **D7:** a throwaway Chromium profile with the unpacked build on chatgpt.com, checking for a console CSP error and the `__tokenomics_chatgpt_msg__` global.
- **C7 Arc:** where Arc reads NativeMessagingHosts.
- **Safari runtime** (needs a device):
  - service-worker `fetch(..., {credentials:'include'})` under ITP
  - reader behaviour before per-site permission is granted
  - whether `chrome.runtime.sendNativeMessage` with a callback (not the `browser.*` promise form) delivers `lastError` on Safari as the code expects
- **Whether Edge 1.1.5 is pending review** or was never submitted (CD2-3).
- **The real host binary run end to end:** not done, because it resolves the real home folder. The pure functions it calls were run through the scratch driver.
- **Mac-side `ProviderVisibilitySync` compare and store precision:** only reasoned about for C5, not run.
- **Response shapes for Claude, ChatGPT, Grok, Perplexity, Midjourney and Leonardo:** still no fixtures, so CD2-1's triggers depend on these APIs staying as they are today.
