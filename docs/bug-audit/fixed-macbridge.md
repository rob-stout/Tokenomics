# MACBRIDGE fixes (branch `fix/audit-macbridge`, base `fix/bug-audit` at 90aefac)

Mac side of the browser bridge: the Chromium native-messaging host (`TokenomicsBridge/`),
the Safari handler, the shared wire types and coder, the exporter and its launch wiring,
the host-manifest installer and the extension install step.

**Verification:** full `xcodebuild test` on the Tokenomics scheme gave **838 passed, 3 skipped,
0 failed** (841 total). The baseline was 805 / 3 / 0, and 33 tests were added (4 of them in the follow-up below). `TokenomicsBridge`
builds. `TokenomicsSafari` with its embedded `TokenomicsSafariExtension` builds after
`npm ci` and `node extension/build.mjs --safari` (unsigned: `CODE_SIGNING_ALLOWED=NO`).

| ID | Status | Commit | Test added | Notes / why not fully fixed |
|---|---|---|---|---|
| C1 | FIXED (Swift side) | b15c6db | `BridgeDateTests` (1–9 fraction digits, whole seconds, `+hh:mm` offsets, malformed and zone-less strings rejected, whole-second encoding, a request shaped like `bridge.ts` output) | `JSONDecoder.bridge` / `JSONEncoder.bridge` now use `BridgeDate`. It splits the fraction off by hand and gives `ISO8601DateFormatter` only the whole-second form, so the result doesn't depend on how lenient the OS is. The Chromium host, the Safari handler and the Mac app all compile the same `BridgeWireTypes.swift` (see `project.yml`), so all three are covered. The encoder writes whole-second UTC, truncated. Still needs one live run on macOS 14 or 15. |
| CD2-1 | FIXED (Mac side) | 24a16c6 | `BridgeRequestDecodingTests.testOneUndecodableSnapshotDoesNotRejectTheRequest` | `snapshots` is decoded element by element (`LossyElement`). Snapshots that fail are dropped and logged to `bridge.log` or os_log. The extension still needs to normalise dates and drop non-finite numbers (EXT package). |
| CD2-2 | FIXED (Mac side) | 24a16c6 | `BridgeCoreAuditFixTests.testClearWebSnapshotsEmptiesExtSide`, `BridgeRequestDecodingTests.testClearWebSnapshots_readFromTopLevelOrRequestedActions` | Today the extension sends **no** signal. The Mac now accepts an optional `clearWebSnapshots: true`, either at the top level of the request or inside `requestedActions`. The host then empties that source's `ext-side.json` snapshots and ignores any snapshots sent in the same message. The file watcher then drops the pools within about a second. Without the flag nothing changes (48 h retention). See "Extension must send" below. |
| CD2-4 | FIXED | 24a16c6 | `testAdditiveNewerSchemaRequestIsAccepted`, `testUndecodableNewerSchemaGivesAClearReason`, `testUndecodableCurrentSchemaIsADecodeFailure` | Both hosts share `BridgeRequestDecoder`, which decodes first. A newer `schemaVersion` that decodes is accepted, with a warning in the log. A newer one that doesn't decode gets `ok:false` with the error "unsupported schemaVersion N: … update the Mac app". |
| CD2-5 | PARTIAL | 24a16c6 | `testDecodesPreviousReleaseFiles`, `testOneUnreadableSnapshotInAFileKeepsTheOthers`, `BridgeLivenessTests.testPreviousReleaseMacSideHasNoHeartbeat` | `ExtSideState.snapshots` and `MacSideState.nativeSnapshots` decode entry by entry. Fixtures in the 2.10.5 / Safari 1.1.5 shape decode. **Not done:** copying unknown keys through on merge. An older Safari handler still re-encodes `ext-side.json` from its own structs and drops fields it doesn't know. That's a bigger change than this pass. |
| C3 | FIXED (Mac side) | 75a5ad1 | `BridgeLivenessTests` (stale, fresh, no heartbeat, no file), `MacSideStateExporterAuditTests.testHeartbeat_…` | The menu-bar app writes `heartbeatAt` every 60 s. The reply gains an optional `macAppRunning`: false when the heartbeat is more than 5 min old or there is no `mac-side.json`, nil when the file predates heartbeats. No `mac-side.json` does not mean "never ran" for the Safari handler, which ships in the standalone App Store app (no menu-bar app at all), nor after an uninstall; reporting it as "not running" made the popup tell those users to open an app they don't have. Fixed in review finding R1 (`fixed-review.md`): the reply also carries `macAppPresent: false` in that case and the extension shows the neutral note. When it is false, `nativeSnapshots` is empty, so frozen numbers aren't served. The reply stays `ok:true` because the exchange worked. The Safari handler reports the menu-bar app's version from `mac-side.json`. The "connected" banner is extension code (see below). A clean quit doesn't clear the heartbeat, so "not running" shows up to 5 min late. |
| C4 | PARTIAL | 75a5ad1 | `MacSideStateExporterAuditTests.testInit_dropsNativeSnapshotsFromDiskButKeepsSettings` | Done here: native snapshots are no longer reloaded from the previous session, so a provider disconnected or uninstalled while the app was closed stops being served. None are served while the app isn't running (C3). **Not done (out of my files):** `UsageViewModel.fetchProviderUsage` should call `exporter.clearNativeSnapshot` on `.notAuthenticated`, `.notInstalled` and `.authExpired`, and when a provider is disconnected or hidden. That's the MACDATA package. The extension must also *replace* its stored native map on `ok:true` (EXT package). |
| C7 | FIXED | 270380b | `NMHChannelManifestTests` (paths, written only when installed, removed on uninstall) | Added Chromium, Chrome Dev, Edge Beta/Dev/Canary, Brave Beta/Nightly and `Arc/User Data`. Each is written **only if that browser's user-data folder exists**. Sources are cited in `NMHManifestInstaller.channelManifestURLs`: chromium `chrome_paths.cc` (`DIR_USER_NATIVE_MESSAGING` = user data dir + `NativeMessagingHosts`), chromium `docs/user_data_dir.md`, the Microsoft Edge "Native messaging" docs (`Microsoft Edge {Channel_Name}`), and brave-core `build/config.gni` (`BraveSoftware/Brave-Browser-Beta` / `-Nightly`). The Arc entry follows the Chromium rule and still needs a live check. The old `Arc/NativeMessagingHosts` entry is kept. |
| CD2-6 | SKIPPED | n/a | n/a | No clear rule exists. Round 2 lists it as a product choice (per-source readings vs. prefer the matching plan). It's left for Rob. |
| M3-1 | FIXED | 3c4419d | none | The exporter is assigned on the menu-bar label at launch instead of in the popover's `onAppear`. There's no unit test because the wiring is in the SwiftUI scene. A test needs the `UsageViewModel` injection seam (A2-8, MACDATA). Live check: after a restart, without clicking the icon, `mac-side.json` should update after the first poll. |
| X3-6 | FIXED | b4340bc | `BrowserExtensionDestinationTests` (bundle-ID mapping, Edge opens Add-ons, Firefox opens help and doesn't poll) | `com.microsoft.edgemac*` (bundle ID confirmed in MicrosoftDocs) opens `microsoftedge.microsoft.com/addons/detail/akeboakoapnlcliaebljgefnihpmohhk`, which returned 200 when checked. `org.mozilla.*` opens the browsers help page with no "Connecting" wait. Everything else goes to the Chrome Web Store as before. **Copy needs Rob's review:** the new Firefox step and the "Open Edge Add-ons" label. |
| C8 | SKIPPED (owner decision) | n/a | n/a | The dev extension ID is still allowed in production manifests, as instructed. |

## Extension must send / handle (EXT package)

1. **CD2-2:** on "Stop reading and delete my data", send one last bridge request **before** `storage.local.clear()` with `clearWebSnapshots: true`. Either the top level or `requestedActions: { clearWebSnapshots: true }` works. Chrome and Edge share one `ext-side.json`, so this also clears Edge's readings until Edge's next poll.
2. **C3:** read `response.macAppRunning`. `false` → don't show "Mac app connected" (for example "Tokenomics on your Mac isn't running"). `undefined` → today's behaviour.
3. **C4:** on every `ok:true` reply, replace the stored `nativeSnapshots` with the reply's set instead of merging. Otherwise the empty set sent while the app isn't running, and providers dropped on the Mac, never disappear.
4. **CD2-4:** bump `schemaVersion` only for breaking changes, and make those changes undecodable for an old host (for example a renamed required field). The Mac now accepts any newer version that still decodes.

## Data layer must do (MACDATA package)

- **C4:** clear the exported native snapshot on `.notAuthenticated`, `.notInstalled` and `.authExpired`, and when a provider is disconnected or hidden (`UsageViewModel`).

## Follow-up: checked against the merged extension (fix/audit-ext, merge 2306847)

The extension's wire shapes match what this branch accepts. No production code changed; the
follow-up only adds `BridgeExtensionWireShapeTests` in `TokenomicsTests/BridgeCoreTests.swift`.

- **CD2-2:** the extension's `revoke` send is `{schemaVersion, envelopeSentAt, extensionId,
  snapshots: [], clearWebSnapshots: true}` at the top level. The host empties that source's
  snapshots. Tested with that exact JSON.
- **Bare ping without consent** (`snapshots: []`, no `settings`) decodes, leaves existing
  readings alone and gets an `ok:true` reply. Tested.
- **CD2-4:** the extension caps its `schemaVersion` at the one the Mac reports. Every reply,
  error replies included, still carries `bridgeSchemaVersion: 1`: it's hard-coded in
  `exitWithError` (`main.swift`) and `errorResponse` (Safari handler), both unchanged. The
  "newer and undecodable" reason is tested.
- **C1:** whole-second (new extension) and millisecond (older extensions) stamps both decode.
  Tested.
- One edge case: when the extension can't format the date, `envelopeSentAt` falls back to
  `''`. The Mac rejects that whole request ("decode failed"), because `envelopeSentAt` is
  required. It shouldn't happen with `Date.now()`, so I left it.
