# Bug audit, round 1, area C: Mac app ↔ browser extension bridge

Branch `fix/bug-audit` at `f5745b2`. This was a read-only audit. No source files were changed.

**What was run**
- Swift: `BridgeCoreTests`, `BridgeWireTypesTests`, `MacSideStateExporterTests`, `NMHManifestInstallerTests`, `ProviderVisibilitySyncTests`, `WebCompanionServiceTests`, `WebCompanionProviderTests` and `MacBridgeIntegrationTests`, built into a private derived-data folder. Result: **TEST SUCCEEDED**.
- Extension tests: **not run.** `extension/node_modules` is missing in this worktree and was not installed.
- A small standalone Swift program checked how `JSONDecoder` and `JSONEncoder` set to `.iso8601` handle dates on this machine (macOS 27.2, built with `-target arm64-apple-macos14.0`).
- The host was never run against the real home folder.

Findings are sorted most severe first.

---

## C1: high (guess, not reproduced): the Mac may reject every extension message on macOS 14

**Where:** `Tokenomics/Models/BridgeWireTypes.swift:121-127` (`JSONDecoder.bridge` uses `.iso8601`) vs `extension/src/bridge.ts:165,270` (`new Date(...).toISOString()`).

**What's wrong:** the extension always sends dates with milliseconds (`"2026-12-04T10:00:00.123Z"`). This applies to `envelopeSentAt`, every `capturedAt`, the visibility `lastChangedAt` stamps (`options-logic.ts:40`) and most `resetsAt` values. The old Foundation `.iso8601` strategy is a long-standing, widely reported case of **rejecting** fractional seconds. The project's deployment target is macOS 14.

On macOS 27 the decode works. I checked that: `"…00.123Z"` parsed fine. So the newer Foundation is lenient. I could not confirm when that changed, and a web search found reports of the strict behavior as late as 2024–25.

No Swift test feeds a millisecond date into `JSONDecoder.bridge`. The test suite passes on the owner's macOS 27 machine either way, so it can't catch this.

**Scenario:** a user on macOS 14 (maybe 15) installs the app and extension. Every `sendNativeMessage` reaches the host and fails at `main.swift:117-121` with "decode failed". The host returns `ok:false`, and because of C2 the extension still shows "Mac app connected". No web pool ever appears on the Mac.

Safari is affected the same way (`SafariWebExtensionHandler.swift:37`).

**Confidence:** medium-low. This is a guess grounded in known Foundation behavior. It was reproduced as *working* on macOS 27 only. It needs one run on a macOS 14 machine or VM.

**Fix:** give `JSONDecoder.bridge` a `.custom` date strategy that tries `ISO8601DateFormatter` with `.withFractionalSeconds` first and then without. Add a test that decodes a `toISOString()` value.

---

## C2: high: the extension treats a host error (`ok:false`) as a successful sync

**Where:** `extension/src/bridge.ts:288-347`. The host side is `TokenomicsBridge/main.swift:56-70` and `SafariWebExtensionHandler.swift:128-139`.

**What's wrong:** `doSend` takes the failure path only when the response is `null`, meaning `chrome.runtime.lastError`. Any response object goes down the success path. That path never checks `response.ok`:
- it sets `lastSuccessAt = Date.now()`
- it logs `Bridge ok — Mac app …`

Every host-side failure returns a well-formed `ok:false` frame, so every one of them is reported as success:
- request can't be decoded (C1, or any schema slip in one snapshot)
- `schemaVersion` newer than the host supports
- request over the 64 KB cap (`BridgeCore.swift:49`)
- flock failure
- no bridge folder
- Safari: "no app group container"

**Scenario:** a future extension bumps `BRIDGE_SCHEMA_VERSION` to 2 while the user still has an older Mac app. The host answers "unsupported schemaVersion 2" on every exchange. The popup shows the green "Mac app connected" chip (`BridgeBanner.tsx:25`) and the status ring fills with "Bridge ok". The Mac never gets another reading, and nothing tells the user or the owner why.

**Confidence:** high. Read only, and the code path is unambiguous. `bridge.test.ts` has no `ok:false` case.

**Fix:** when `response.ok === false`, append an `error` status containing `response.error` and don't touch `lastSuccessAt`. The banner then shows "connection unstable" or falls back to "not connected".

---

## C3: medium: "Mac app connected" and old Mac numbers persist after the Mac app is quit or deleted; Safari reports its own version as the Mac app's

**Where:**
- `TokenomicsBridge/main.swift:162-168`
- `SafariWebExtensionHandler.swift:80-85` and `124-126`
- `extension/src/popup/components/BridgeBanner.tsx:25`

**What's wrong:** the Chrome/Edge helper lives inside the app bundle and runs on its own. The Safari handler lives in the App Store companion. Both answer from whatever `mac-side.json` is on disk, and they always answer `ok:true`. Nothing checks that the menu-bar app is running or still installed.

On top of that, the Safari handler's `macAppVersion()` reads **its own** bundle version (the Safari companion's 1.1.x), not the menu-bar app's version.

**Scenarios:**
1. **Mac app quit:** the user quits Tokenomics. Chrome keeps launching the helper, which still sits in the bundle. The helper serves the last `nativeSnapshots` (Claude Code, Codex, Copilot…) with `ok:true`. The popup keeps saying "Mac app connected" indefinitely, and the Codex/Copilot cards show frozen numbers (only the "Updated Xh ago" footer hints at it).
2. **Safari without the menu-bar app:** a Safari user installs only "Tokenomics for Safari" from the App Store. They get "Mac app connected — Mac app 1.1.5" even though no menu-bar app exists. If the menu-bar app was installed earlier and later deleted, its old `mac-side.json` in the App Group keeps feeding stale native data forever.

**Confidence:** high for the code paths (read only). How visible this is depends on the "Updated Xh ago" footer.

**Fix:** have the host report Mac liveness separately from `ok`. One option is a heartbeat timestamp that the Mac app rewrites into `mac-side.json` every minute or so (today `updatedAt` only changes when a native poll runs). The banner keys off that. The Safari handler should send the menu-bar app's version as written in `mac-side.json` (`macAppVersion`), not its own bundle's.

---

## C4: medium: a native provider the user disconnected never disappears from the extension

**Where:**
- `extension/src/bridge.ts:220-232`: `mergeNativeSnapshots` only adds or replaces, never removes.
- `Tokenomics/ViewModels/UsageViewModel.swift:1156-1162`: a native snapshot is exported only on a successful fetch. It is never cleared when a native provider errors, signs out, or is uninstalled.
- `MacSideStateExporter.swift:30-33`: the exporter reloads old snapshots from disk at launch.

**Scenario:** the user signs out of GitHub Copilot (or removes Cursor) on the Mac, and the Mac popover drops it. The extension's `nativeSnapshots.copilot` entry is never removed:
- the Mac never clears its own copy
- even if it did, the extension merge would keep the old entry

The popup keeps a Copilot tab with the last numbers for good (`popup-logic.ts:149-160` shows native-only providers whenever a snapshot exists). Bars whose reset time has passed still show the old percentage.

**Confidence:** high (read only).

**Fix:** treat the response's `nativeSnapshots` as the complete set: replace the stored map instead of merging. On the Mac, call `clearNativeSnapshot` when a native provider's fetch ends in `notAuthenticated`, `notInstalled` or `authExpired`.

---

## C5: low: timestamp formats don't match, so ties within the same second go to whichever side wrote the shorter string

**Where:**
- `BridgeWireTypes.swift:112-118`: the encoder writes whole seconds. I reproduced this: 1.5 s is encoded as `"…00:00:01Z"`.
- `extension/src/bridge.ts:209` and `227`: the extension compares ISO **strings**.
- `options-logic.ts:40`: the extension stamps visibility with milliseconds.

**What's wrong:** compared as strings, `"…10:00:05Z" > "…10:00:05.300Z"` is `true`, because `Z` sorts after `.` (checked in node). Any Mac-written stamp therefore beats an extension stamp from the same second, even when the extension's change came later.

The Swift merger compares `Date`s instead. It works with the truncated value read from the file but the precise one from the request. So the three merge points don't agree on the same pair.

**Scenario:** the user toggles a provider in the extension, and the Mac app also writes that provider's stamp within the same wall-clock second (for example, adopting a change from another browser). The extension can flip back to the Mac's value. This is rare, and the result is a toggle that "doesn't stick" once.

**Confidence:** high on the mechanism, low on real-world frequency. Checked by running the date encoder and a node string comparison.

**Fix:** compare `Date.parse()` values in the extension (as `provider-order.ts` already does), and stamp visibility in whole seconds like `nextOrderStamp` does.

---

## C6: low: a reading made during an in-flight send waits up to 60 s

**Where:** `extension/src/bridge.ts:236-241` and `358-366`.

**What's wrong:** `sendBridgeBatch` is single-flight. A debounced `scheduleBridgeSend` that fires while another send is in flight gets back the in-flight promise. That send read `chrome.storage` **before** the new snapshot or visibility toggle was written. The new data is not queued and waits for the next trigger, usually the 1-minute heartbeat.

**Scenario:** the user sends a ChatGPT message. The 5 s activity refresh writes a new snapshot while a heartbeat exchange is in flight. The Mac shows the new number about a minute late instead of within about a second.

**Confidence:** high on the mechanism (read only). The impact is latency only.

**Fix:** if a send is requested while one is in flight, set a "dirty" flag and run one more `doSend` after the current one finishes.

---

## C7: low: the native-messaging manifest isn't written for several Chromium browsers

**Where:** `Tokenomics/Services/NMHManifestInstaller.swift:57-71`.

**What's wrong:** these browsers get no manifest:
- **Chromium** (`Chromium/NativeMessagingHosts`). This is the browser the project's own notes use for live verification.
- **Chrome Dev** (`Google/Chrome Dev`)
- **Edge Beta / Dev / Canary** (`Microsoft Edge Beta`, `Microsoft Edge Dev`, `Microsoft Edge Canary`)
- **Brave Beta / Nightly**

In those browsers `sendNativeMessage` fails with "host not found". The popup says "Works on its own. Get the Mac app" even when the Mac app is installed and running.

The Arc and Opera folders in the list are also unverified. They are a guess either way: Arc may read the Chrome folder or `Arc/User Data/...`.

**Confidence:** high that the paths are absent (read only). Medium on exact folder names for Arc and Opera.

**Fix:** add the missing channel folders, and check where Arc and Opera actually look for host manifests.

---

## C8: low (security): the dev extension ID in production `allowed_origins` can be claimed by anyone

**Where:** `NMHManifestInstaller.swift:23-27` (third ID) and `extension/src/manifest.json` (`"key"`, checked into the repo).

**What's wrong:** an unpacked extension's ID comes from the public `key` in its manifest. No private key is needed. Anyone can copy that `key` into an unpacked extension of their own and get ID `gcjaebikgcbccgbnbcimccflcgoeefio`, which every shipped Mac app allows. That extension can then:
- read the Mac's native usage (Claude Code, Codex, Copilot, Cursor percentages and plan names)
- write made-up web-pool numbers into `ext-side.json`, which the Mac displays and alerts on

**Precondition:** the user has to load an unpacked extension in developer mode. Store listings strip `key`.

**Confidence:** high on the mechanism (read only). Low practical risk.

**Fix:** only include the dev ID in Debug builds (for example `#if DEBUG`), or let a developer setting opt into it.

---

## C9: low: extension versions before 1.1.5 still re-poll every site on every exchange for 5 minutes after a Mac refresh

**Where:** `BridgeCore.swift:203` (commands are re-sent until 5 minutes old) together with older extension builds that lack the `issuedAt` check that sits in today's `bridge.ts:328-336`.

**Scenario:** a Safari user whose App Store update hasn't landed, or a Chrome profile with updates pinned, clicks Refresh on the Mac. For 5 minutes that extension acts on the `refreshWebProviders` command on every bridge exchange: each poll triggers a send, each send returns the command, and so on. Every AI site gets hit repeatedly, which risks 429 errors or rate-limit flags on the account.

This is the same family as the bug fixed in 1b33e8a. It's bounded to 5 minutes but still reachable.

**Confidence:** medium (read only; behavior inferred from the commit message of 1b33e8a).

**Fix:** have the Mac send the command only to extensions that support the dedupe (for example, gated on an extension version or capability field in the request), or shorten the lifetime to roughly one heartbeat.

---

## Looked at and found sound

- **NMH framing:** 4-byte little-endian length on both read and write. Partial reads and EOF exit cleanly. The 64 KB inbound cap is far above a realistic payload (about 15 KB estimated for 10 snapshots). Responses are tiny next to Chrome's 1 MB limit.
- **No stdout pollution:** stderr goes to `/dev/null`, logs go to `bridge.log` (rotated at 1 MB), and stdout carries only the frame.
- **File exchange:**
  - every writer uses a temp file plus `rename`, so readers never see a half-written file
  - writers take an exclusive `flock` on `bridge.lock`
  - flock is released automatically if the process dies, so no stale lock is left
  - Chrome and Edge hosts are serialized by the lock
  - the Safari handler uses its own folder and lock
  - the Mac merges the two `ext-side.json` copies newest-per-key (`BridgeMerger.combine`)
- **File growth:** snapshots and visibility are keyed by provider id, so growth is bounded unless a hostile extension is involved (C8).
- **App Group:** `group.com.robstout.tokenomics` is identical in all four entitlement files (app, widgets, Safari app, Safari extension) and in `BridgeCore.swift`.
- **No path traversal:** all filenames are fixed. Provider keys are only dictionary keys and never become paths.
- **Unknown values:** unknown provider ids are ignored on the Mac (`ProviderId(rawValue:)`). The extension only shows ids it knows. Unknown command kinds are logged as warnings.
- **Refresh-loop siblings:** none found in the current builds.
  - The Mac reacts to `ext-side.json` changes with `refreshBridgeProviders` (a local read), never with `refresh()`, so no command is re-queued.
  - Readings that came from the bridge are never echoed back as "native" (`UsageViewModel.swift:1157`).
  - Order sync keeps the incoming stamp, so there's no ping-pong.
- **Bad `resetsAt` values:** `toBridgeSnapshotSafe` keeps one bad `resetsAt` from sinking the whole batch. Spot-checked readers (Claude, Grok, Perplexity, ChatGPT, Gemini) guard against NaN utilization.
- **Optional fields:** older and newer schema fields are optional on both sides (`extraWindows`, `credits`, `showsResetWithOverride`, `providerOrder`, `issuedAt`).
- **Manifest install:** skipped under App Translocation. Rewritten on every launch, so a moved or updated app repoints the manifest. Removed by the uninstaller.

## Not covered (for later rounds)

- The **macOS 14/15 decode question in C1**. Needs a real run on an older macOS.
- **Live runs** in Chrome, Edge, Brave, Arc or Safari. Nothing here was exercised in a browser, and the Safari handler was not run.
- **Extension unit tests and typecheck:** `node_modules` is missing in this worktree.
- **`TokenomicsIntegrationTests`:** not run.
- **Where Arc and Opera actually look for host manifests** (C7).
- **The visibility model itself:** hiding "Claude" in the extension also hides Claude Code on the Mac, because the sync is brand-wide. This may be intended; it's a product question.
- **Dead code with no user-visible effect today:** `requestedActions.refreshNativeProviders` and `WebCompanionService.onRefreshRequested`. Nothing writes or fires them.
- **Native exports drop extra bars and credits:** `makeBridgeSnapshot` leaves out `extraWindows`, `credits` and `estimated`. This is a feature gap, not a sync bug.
- **TCC / group-container access prompts** for the unsandboxed main app reading the Safari App Group on macOS 15+. Not tested.
