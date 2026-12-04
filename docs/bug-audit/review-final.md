# Final review: fix/bug-audit (f5745b2..1b36ad8)

Independent review of the four fix packages, the test-isolation fix and the merged
`feat/uninstall-checkoff`. Read-only; nothing in the source was changed.

**Verdict: needs changes.** 1 must-fix, 6 should-fix, 7 for the owner to know, 4 report
claims that don't hold. The bridge wire format is compatible in all four
old/new combinations, and the consent handshake can't deadlock. The uninstall held-quit
and window-closed paths still work after the merges. No macOS 15+ API is used without
an availability check.

How I checked, overall:
- `npm run typecheck`: clean. `npm test`: 361 passing (same as the baseline).
- `xcodebuild build-for-testing` (Tokenomics scheme, private derived data): builds; warnings
  listed under R9.
- Repro scripts in `scratchpad/review-final/repro.test.ts`, bundled with the extension's
  esbuild and run with `node --test`: R1 (extension half) and R3 both reproduce.
- Everything else was traced by reading the code paths cited.

---

## Must fix before merge

### R1 (high): Safari users without the Mac app get a permanent "Mac app isn't running" warning
- **Where:** `TokenomicsBridge/BridgeCore.swift:259`, `TokenomicsSafariExtension/SafariWebExtensionHandler.swift:86`,
  `extension/src/popup/popup-logic.ts:274`, `extension/src/popup/components/BridgeBanner.tsx` (macNotRunning).
- **What's wrong:** `compose` maps a missing `mac-side.json` to `macAppRunning: false`. The
  comment there says "no mac-side.json means no menu-bar app has ever run on this account".
  For the Chromium host that can't happen, because the host ships inside the Mac app. The
  Safari handler is different: it ships in the standalone App Store app ("Tokenomics for
  Safari", whose `ContentView` invites people to "Get the full Tokenomics app for Mac"), and
  it reads the App Group copy of `mac-side.json`. For anyone without the menu-bar app that
  file doesn't exist. Every Safari exchange then comes back `ok:true, macAppRunning:false`,
  so `bridgeBannerKind` returns `macNotRunning`. The popup then shows a caution banner, "Mac
  app isn't running. Open Tokenomics on your Mac to sync.", for good.
- **Failing scenarios:**
  1. A Safari-only user (App Store app, never installed the DMG) opens the popup. They get
     a caution about an app they don't have. Before this change they saw the "Mac app
     connected" chip, which was also wrong but harmless.
  2. Someone runs the Mac app's Uninstall. It deletes `Group Containers/group.com.robstout.tokenomics`,
     which holds `mac-side.json`. Safari then tells them to open the app they just removed.
- **How checked:** read the code. `BridgeLivenessTests.testComposeWithoutMacSideFileReportsNotRunning`
  asserts this exact behaviour. The extension half reproduces in `repro.test.ts` ("R1"):
  `macAppRunning:false` with `lastMacAppVersion:'unknown'` gives `macNotRunning`.
- **Fix (smallest):** in `bridgeBannerKind`, treat `macAppRunning === false && lastMacAppVersion === 'unknown'`
  as `note` ("Works on its own. Get the Mac app"). The Safari handler sends `"unknown"`
  exactly when there's no `mac-side.json`. The Chromium host reads the version from its own
  bundle, so it never sends it. Keep `liveNativeSnapshots` hiding native readings in that
  case.
  Cleaner alternative: return `macAppRunning: nil` from `compose` when `macSide == nil`, and
  add an optional `macAppPresent: false` field. Either way, change the test so it no longer
  encodes the bug, and add a test for the banner.

---

## Should fix

### R2 (medium): the "skip unchanged widget writes" fix (A6/B5) almost never skips; timelines still reload every minute
- **Where:** `Tokenomics/ViewModels/UsageViewModel.swift:1384-1385` and `:1442`,
  `Tokenomics/Services/WidgetDataStore.swift:224,250,264`,
  `Tokenomics/Services/WebCompanionService.swift:138-140,170-179`.
- **What's wrong:** there are two problems.
  1. `pushToWidgets` now passes each provider's `lastSynced` into the payload (per-entry
     `lastSynced`, plus `updatedAt` = the oldest of them). `lastSynced` is set to `Date()` on
     every successful fetch, so the encoded bytes change on every poll, and
     `existing == data` is almost never true. Codex and Gemini CLI poll every 60 s,
     including while idle (A5). Anyone with one of them connected therefore still gets a
     `widget-data.json` rewrite and a `reloadAllTimelines()` every minute, as before the fix.
     The widget never reads the per-entry `lastSynced` (grep `TokenomicsWidgets/`: only
     `updatedAt` is used).
  2. Round 2 named a second unconditional reload source, and it is untouched.
     `WebCompanionService.handleStateChange` calls `scheduleWidgetReload()` on every
     `ext-side.json` change. The extension's 1-minute heartbeat makes the host rewrite
     `ext-side.json` (`BridgeMerger.merge` always stamps `updatedAt: now`, `main.swift:157-160`).
     So every extension user gets a reload every minute, even when nothing changed. The
     comment on `refreshBridgeProviders` says this is exactly what must not happen.
- **Failing scenario:** a Codex user with the widget and the Chrome extension. Nothing changes
  for an hour, yet `widget-data.json` is rewritten about 60 times and timelines reload about
  120 times.
- **How checked:** read the code. `WidgetWriteTests.testWrite_identicalPayload_doesNotRewrite`
  passes only because it holds `syncedAt` constant, which real polling never does.
- **Fix:** compare the payload without the time stamps: build the snapshot with
  `lastSynced`/`updatedAt` set to nil, compare that, and write the real one only on a
  difference. Or drop the per-entry `lastSynced` (unused) and round `updatedAt` to the
  minute. In `WebCompanionService`, reload only when the merged snapshots or visibility
  changed, not on every file event. `refreshBridgeProviders` already pushes widgets when
  something changed.

### R3 (medium): the extension zeroes readings the Mac deliberately keeps, so the two disagree after a reset date
- **Where:** `extension/src/snapshot.ts:80-88` (`hasWindowReset` / `effectiveUtilization`),
  `extension/src/popup/popup.tsx:103-107`, `extension/src/badge.ts:22`, compared with
  `Tokenomics/Models/Provider.swift:615-617` (`clearedIfReset`).
- **What's wrong:** the Mac (A4) empties a window only when its reset passed *after* the
  reading was taken. A reading taken after its own reset time is kept, on purpose: late
  rollovers, and Copilot's day-granular reset date. The extension (D2) zeroes any window
  whose `resetsAt` is in the past and never looks at `capturedAt`. Native snapshots go
  through the same `barProps`, so both rules are live at once.
- **Failing scenario:** Copilot's reset date is "2026-12-01", parsed as 00:00 UTC. At 15:00
  UTC GitHub still reports 80% because it hasn't rolled over. The Mac shows 80%. The Mac
  exports that reading (capturedAt 14:59). The extension popup shows Copilot at 0%,
  "Resetting now", and the badge counts it as 0. This lasts until GitHub rolls over, which
  can take the rest of the day.
- **How checked:** reproduced in `repro.test.ts` ("R3"): `hasWindowReset` is true and
  `pickBadgeValue` returns 0 for a reading captured after its `resetsAt`.
- **Fix:** give `hasWindowReset` the snapshot's `capturedAt`, and only treat the window as
  reset when `capturedAt < resetsAt <= now`, matching `clearedIfReset`. Add the same "taken
  after reset is kept" test the Mac has.

### R4 (low): "Stop reading and delete my data" can lose to a bridge send already in flight
- **Where:** `extension/src/storage.ts:117-123`, `extension/src/background.ts:225-233`,
  `extension/src/bridge.ts:323-333` (`sendWithoutConsent` isn't serialized with
  `sendBridgeBatch`), `bridge.ts:380-466`.
- **What's wrong:** the revoke notice is its own `sendNativeMessage`. It doesn't wait for an
  in-flight `doSend`. Each message starts a separate host process, and they take
  `bridge.lock` in whatever order they reach it.
- **Failing scenario:** a debounced snapshot send or the minute heartbeat is mid-flight when
  the user clicks delete. If its host process takes the lock after the revoke host, it merges
  that browser's snapshots back into `ext-side.json`, and the Mac keeps showing them for up
  to 48 h. A second, smaller window: `doSend` re-checks consent once, at `bridge.ts:383`, and
  then makes 4-6 more awaited storage writes. A `storage.local.clear()` landing between them
  lets `nativeSnapshots`, `providerVisibility` or `bridgeState` be written back after the
  clear.
- **How checked:** read the code. The report itself says the ordering has no test
  (`storage.ts` can't load in node).
- **Fix:** have `sendRevokeNotice` wait for `inFlightPromise` and `followUpPromise` (and cancel
  the debounce timer) before it sends. Re-check consent before each storage write in
  `doSend`'s reply handling, or write them as one `storageSet`.

### R5 (low): `brew uninstall --zap` leaves the new C7 host manifests behind
- **Where:** `Casks/tokenomics.rb` (zap list) compared with
  `Tokenomics/Services/NMHManifestInstaller.swift:86-102`. The tap copy at
  `/opt/homebrew/Library/Taps/rob-stout/homebrew-tap/Casks/tokenomics.rb` needs the same change.
- **What's wrong:** the app now writes manifests for Chromium, Chrome Dev, Edge
  Beta/Dev/Canary, Brave Beta/Nightly and `Arc/User Data`. The in-app uninstaller removes
  them (`removeAll` includes `channelManifestURLs`, checked). The cask's zap list still has
  only the original 8. The `UninstallService` doc comment also still says "eight browser
  native-messaging manifests" (`UninstallService.swift:8`).
- **Failing scenario:** an Arc or Edge Beta user runs `brew uninstall --zap tokenomics`, and
  `…/Arc/User Data/NativeMessagingHosts/com.tokenomics.bridge.json` is left pointing at a
  deleted binary.
- **How checked:** read the code.
- **Fix:** add the 8 channel paths to the zap list in both cask copies (it syncs at the next
  release), and fix the comment.

### R6 (low): the known uninstall gap, confirmed and sized: mostly closed by the quit sweep, but a race at quit remains
- **Where:** `Tokenomics/Services/MacSideStateExporter.swift:90-100,163-164` (heartbeat;
  `write` recreates the folder), `TokenomicsBridge/BridgeCore.swift:384-389`
  (`containerURL()` creates the Bridge folder *on read*, reached through
  `WebCompanionService.sourceDirectories()` from every web-pool read),
  `Tokenomics/Services/UninstallService.swift:119-137` (sweep at `willTerminate`),
  `Tokenomics/App/TokenomicsApp.swift:338-363`.
- **What I found:**
  - While the done screen is up, several writers recreate what the cleanup deleted:
    - the 60 s heartbeat and every poll export (`Application Support/Tokenomics/Bridge`, plus
      the App Group mirror)
    - every web-pool read (`containerURL()` → `createDirectory`)
    - widget writes (App Group container)
    - `AppDefaults.store` writes such as alert state, settings and caches (preferences)
  - `sweepAgainOnQuit` deletes all of these again at `willTerminate`, so the leftovers above
    are cleared.
  - `markStopped()` is correctly skipped once `phase != .confirming`.
  - What's left is a race. The sweep runs on the main thread, while the exporter actor and
    the web-pool provider actors run on the cooperative pool. Two cases leave
    `Bridge/{mac-side.json,bridge.lock}` (and/or the App Group `mac-side.json`) after the
    app is gone:
    - a debounced exporter write scheduled up to 250 ms before Done, firing during or
      after the sweep and before `exit`
    - a web-pool read already in progress
  - Rough size: about 2-3 such writes a minute against a sweep-to-exit window of tens of
    milliseconds, so a fraction of a percent of uninstalls.
  - Nothing at all re-sweeps after a crash or force-quit on the done screen.
- **How checked:** read the code; not reproduced (an uninstall can't be run here).
- **Fix:** when the uninstall starts (`UninstallViewModel.uninstall()`), call a new
  `MacSideStateExporter.shutDown()` that cancels the heartbeat and the pending write and
  makes `performWrite` a no-op. Also `stopPolling()` and `webCompanionService.stopWatching()`.
  That stops the recreation at the source instead of relying on the sweep's timing.

### R7 (low; existed before, now reachable from more places): an older fetch can overwrite a newer one for the same provider
- **Where:** `Tokenomics/ViewModels/UsageViewModel.swift:626-638` (`retryFailedProviders`),
  `:650-659` (`refreshStaleProviders`), `:1288` (`fetchAllProviders`), the error paths at
  `:1483,:1491`, and `applyFetched`. `PollingService.swift:143-153` guards only its own loop.
- **What's wrong:** A7's "a provider still fetching is skipped, not stacked" holds only
  inside `PollingService`. The network-restored retry, the popover's stale refresh and
  Refresh all call `fetchProvider` or `fetchSingleProvider` directly, so a provider can have
  two fetches in flight at once. The error path writes back `currentState.usage` as it was
  when *that* fetch started, and `applyFetched` doesn't check which fetch is newer.
- **Failing scenario:** a Claude poll starts on a flaky network and hangs until the 20 s
  timeout. The Wi-Fi comes back, `retryFailedProviders` fetches Claude again, and the new
  reading R2 is applied. 18 s later the hung poll fails and puts back the older reading R0
  with "Couldn't refresh · last read 12m ago". That stays until the next Claude poll.
- **How checked:** read the code.
- **Fix:** keep a per-provider generation counter in `UsageViewModel`. Increment it when a
  fetch starts and ignore results from an older generation in `applyFetched`. Or route
  every entry point through `PollingService.launch`.

---

## Fine as is, but the owner should know

### R8 (low): the Codex reader can read up to 8 MB per file, every minute, with no cache
`CodexProvider.swift:95-107,141-164`. It runs on the provider actor, not the main thread.
Files without a windowed main-limit line are read in full (16 KB → 128 KB → 1 MB → 8 MB).
`findLatestReading` keeps going through every file in the last 7 day folders until it has
found 3 windowed readings. The usual case is cheap: the newest file has a rate-limit line
near its end. If the recent files don't have one (older Codex versions, aborted sessions),
every minute re-reads all of them in full. A per-file cache keyed on (path, mtime, size)
would make this free. `CodexTokenCount` is now dead in production (only
`ProviderParsingTests` uses it).

### R9 (low): new build warnings
These come from the diff; the rest of the warning list predates it.
- `TokenomicsTests/PopoverBrandAggregationTests.swift:29,36,37`: main-actor `preserved` used
  from the nonisolated `setUp`/`tearDown` (test isolation commit 5e697ca). This becomes an
  error under the Swift 6 language mode.
- `TokenomicsTests/DeepLinkAndRefreshTests.swift:59`: mutation of captured `posts` in a
  `@Sendable` observer block (7374eae).

No new warnings in app code from the fix packages. The `UsageViewModel.swift:513` weak-capture
warning and `UpdaterService.swift:96` both predate the diff.

### R10 (low): dead branches left by the test-host split
`TestHostApp` has no app delegate, so these can't run any more:
- `AppDelegate`'s test branch for `macSideStateExporter` (`TokenomicsApp.swift:274-280`)
- the `guard !RuntimeEnvironment.isRunningTests` in `applicationDidFinishLaunching` (`:304`)
- the `isRunningTests` parameter of `shouldMarkBridgeStopped` (`:358-363`)

They're harmless as belt-and-braces. Note that `BridgeStopOnQuitTests` only tests the pure
predicate, not the wiring.

### R11 (low): one state, three phrasings
A window whose reset passed reads:
- "Reset — refreshing…" in the popover and the widgets (`WindowUsage.resetPendingText`,
  written into the widget file as `sublabelOverride`)
- "Resetting now" in the small widget's own reset line (B2-4) and in the extension (D2)

Worth one word before release.

### R12 (low): heartbeat edge cases
- On wake, the extension's 1-minute alarm and the Mac's heartbeat (`Task.sleep` on the
  continuous clock, due at wake) race. One exchange can report "not running" and empty the
  extension's native map for up to a minute.
- With a debug build and the release app running at the same time (Rob's setup), they share
  `mac-side.json`. Quitting either one writes the 1970 heartbeat, and each launch drops the
  other's native snapshots, so the extension says "not running" for up to 60 s. Developer-only.

### R13 (low): A1 keeps a provider connected through any status other than 401
Runway, Stability and ElevenLabs map only 401 to `tokenExpired`. A 403 (for example an
org-level block) now leaves the provider connected under its cached plan, with a fetch
error caption, instead of signing it out. Cursor maps 401 and 403 and is unaffected. No real
403-for-revoked-key response is known, so this is a note, not a bug.

### R14 (low): B6 drops refreshes, with a misleading message, whenever any provider is loading
`RefreshThrottle.isRefreshInProgress` is `viewModel.isLoading`, which is true while *any*
provider's poll is in flight. Since A7 that includes a single provider waiting out a 20 s
timeout. Meanwhile the widget ↻, Spotlight's Refresh and ⌘R are dropped. Spotlight then
answers "Usage was refreshed moments ago." when no refresh ran. This happens during the
launch poll too, because M3-5 seeds every cached provider as connected, so they all load
together. The data still arrives from the poll, so this is wording, not lost data.

### Tests (item 5)
- **Tests that encode a bug or can't catch the regression they guard:**
  - `testComposeWithoutMacSideFileReportsNotRunning` asserts R1's behaviour.
  - `WidgetWriteTests` uses a constant `syncedAt` (R2).
- **Timing-based tests that could flake under load:**
  - `MacSideStateExporterAuditTests` (400 ms / 900 ms sleeps)
  - `testHeartbeat_*`
- **An uncommitted edit is sitting in the worktree:** `TokenomicsTests/NotificationServiceTests.swift`
  waits for deliveries per value. That flake is real in production too. Each banner is its
  own `Task`, so two evaluations milliseconds apart (Refresh overlapping a poll) can post
  the 90% banner after the 100% one under the same identifier. It's rare; noting it.
- **Important fixes with no test of the real path:**
  - CD2-2 ordering and the R4 race
  - the `applicationWillTerminate` → `markStopped` wiring
  - `WebCompanionService` reload frequency
  - X3-4 token deletion
  - D12 bfcache
- **Real resources:** I found no test that reaches real settings, Keychain, bridge files or
  widgets. `redetectProviders()` reads the real Keychain through `APIKeyService.read`, but
  no test calls it. Keep it that way, or inject the key reader.

---

## Claims in the fixed-*.md reports that are not true

1. **fixed-macdata, A6/B5:** "identical bytes skip the write and the timeline reload". The
   mechanism exists, but per-entry `lastSynced = Date()` changes the bytes on every
   successful poll, and the `WebCompanionService` reload path round 2 named was not
   touched (R2).
2. **fixed-macdata, A7:** "a provider still fetching is skipped, not stacked". This is true
   only for `PollingService`'s loop. Retry-on-network-restore, the popover's stale refresh
   and Refresh bypass it (R7).
3. **fixed-macbridge, C3:** "false when … there is no `mac-side.json`" is presented as
   correct, with the reason that no menu-bar app has ever run. That reasoning doesn't hold
   for the standalone Safari app or after an uninstall (R1).
4. **fixed-ext, D8:** "Consent withdrawn while the Mac is answering → the reply is not
   stored". It's checked once, before 4-6 awaited writes, and the revoke notice isn't
   ordered against an in-flight send (R4).

---

## Checked and found sound

- **Wire format, new extension + old host:** whole-second dates decode under `.iso8601`. The
  unknown `clearWebSnapshots` is ignored. A missing `macAppRunning` maps to null, which keeps
  the old behaviour. `nativeSnapshots` is always an array, so it replaces the stored map.
- **Wire format, old extension + new host:** millisecond dates parse in `BridgeDate`. An
  empty `nativeSnapshots` while the app isn't running is merged, not replaced, in old
  extensions, which is acceptable.
- **Error replies:** `ok:false` frames from both hosts carry `bridgeSchemaVersion: 1` and no
  `macAppRunning`, and the extension doesn't touch native data for them.
- **Bare ping without consent:** `snapshots: []` with no `settings` decodes.
- **Revoke:** top-level `clearWebSnapshots` empties the snapshots.
- **Lossy decoding:** snapshots in requests and both files are decoded one by one.
- **Consent gate:** the READY/GO handshake covers both script orders at `document_start`
  (each side registers its listener before it posts). STOP then GO re-opens and re-posts
  (Leonardo resets `lastPosted*`). On update with consent already given, the SW restarts
  readers in `onInstalled`. Already-open tabs behave as before.
- **B4:** the persisted alert state follows the window's current `resetsAt` and resets only on
  "stored reset passed and a later one arrived", so it can't suppress alerts forever or
  repeat them on rolling windows.
- **Uninstall check-off:** pacing is skipped once the window is closed or a quit is held.
  `shouldTerminateNow` and `windowClosed` both end a pause, `finish` releases the held
  quit, and the 30 s limit still applies. Rows check top-down and never run ahead of the
  removal, including when a run reports nothing.
- **Test isolation:**
  - Production can't take the test branch (it would need XCTest loaded).
  - No `@AppStorage` is left without `store:`.
  - The only `UserDefaults.standard` uses are Sparkle's own key and `removePreferences`,
    both intentional.
- **macOS 14:** `When(widgetFamily:)` is macOS 14+, `restorationBehavior` is guarded, and
  `AsyncStream.makeStream`, `Task.sleep(until:clock:)` and `NSLock.withLock` are all available.
