# Fixes for the final review (review-final.md)

Branch `fix/audit-review-fixes`, from `fix/bug-audit` (c65aa5a). One commit per finding.

| Finding | Status | Commit | Tests added / changed |
|---|---|---|---|
| R1 Safari-only / uninstalled users told "Mac app isn't running" | FIXED | c924f6d | Swift: `testComposeWithoutMacSideFileReportsAppAbsent` (replaces `…ReportsNotRunning`), `testComposeWithStaleHeartbeatReportsPresentButNotRunning`. Extension: "R1: no mac-side file…", "R1: installed but quit (stale heartbeat)…", "R1: fresh heartbeat…", "R1: a host without macAppPresent falls back…", "R1: macAppPresent from the reply is stored…" |
| R2 widget writes/reloads every minute | FIXED | a405183 | `WidgetWriteTests`: `testWrite_unchangedNumbers_newReadTime_doesNotRewrite` (replaces the constant-time test), `testWrite_unchangedNumbers_refreshesOnceTheAgeIsOld`, `testWrite_ageRefresh_keepsOldestReadTime`. `WebCompanionServiceTests`: `testContentDiffers_heartbeatOnlyRewrite_isNoChange`, `testContentDiffers_newReadingOrVisibility_isChange` |
| R3 extension zeroes readings the Mac keeps | FIXED | 4007ca5 | "R3: a reading taken after its own reset time is kept (matches the Mac)", "R3: the badge keeps a reading taken after its reset time"; D2 tests updated to pass `capturedAt` |
| R4 revoke vs in-flight bridge send | FIXED | f9316e1 | "R4: the revoke notice waits for an in-flight send…", "R4: a pending debounced send is dropped…", "R4: after the revoke, sends carry no readings…", "R4: a storage clear between the reply writes stops every later write" |
| R5 `brew uninstall --zap` leaves channel manifests | FIXED (this repo) | 4b71906 | `testRemovesEveryManifestTheInstallerCanWrite`, `testCaskZapListsEveryManifest` |
| R6 uninstall writers recreating files | FIXED | 172be53 | `testWritersStopOnceBeforeTheRunStarts`, `testHeldQuitStillWaitsWithWritersStopped`, `testClosingBeforeUninstallDoesNotStopWriters`, `testShutDown_nothingRecreatesTheDeletedFolder`, `testContainerURL_readOnlyDoesNotCreateTheFolder` |
| R7 older fetch overwrites newer | FIXED | 8512e66 | `FetchOrderingTests` (3 tests) |
| Notification delivery order | FIXED | 841884f | `testBackToBackAlerts_postInOrder`; the `run` helper fires values back to back again |
| Untrue report claims (4) | CORRECTED | 1d06abc | docs only |

## R1

- **What changed:** `BridgeResponse` gains an optional `macAppPresent`. `compose` sets it to
  `false` when there is no `mac-side.json` and `true` otherwise. `macAppRunning` stays `false`
  in that case, so native readings stay hidden.
- **Extension:** `bridgeBannerKind` returns `note` ("Works on its own. Get the Mac app") when
  the app is absent. `macNotRunning` is kept for "installed but quit".
- **Compatibility:**
  - Old host + new extension: no `macAppPresent`, so the extension falls back on the review's
    rule. The Safari handler sends `macAppVersion: "unknown"` exactly when there is no
    `mac-side.json`. The Chromium host always sends its own bundle version.
  - New host + old extension: the extra field is ignored.
- **Not covered:** someone who drags the app to the Trash without using Uninstall keeps the
  App Group `mac-side.json`, with the quit-time 1970 heartbeat in it. To the Safari handler
  that is "installed but not running", so they still get the warning. The hosts can't tell
  this case apart from a quit app.

## R2

- **Widget file:** `WidgetDataStore.write` compares the snapshot with its read times removed
  (`updatedAt` and each entry's `lastSynced`). It strips those keys from the JSON, so a field
  added later still counts as content. An unchanged reading isn't written and doesn't reload
  timelines.
- **Data age stays truthful:**
  - A skipped write keeps the file's older `updatedAt`, so the widget never looks fresher
    than it is.
  - The time is refreshed once it is 15 minutes old (`ageRefreshInterval`). The shown age is
    therefore at most about 15 minutes older than the newest confirmation. That means up to
    4 reloads an hour when nothing changes, down from 60 or more.
  - If you want the age closer to real time, that one constant is the knob.
- **`WebCompanionService`:** `handleStateChange` reloads timelines only when the snapshots,
  visibility or order changed. `contentDiffers` ignores `updatedAt`, which the extension's
  heartbeat rewrites every minute. `refreshBridgeProviders` still pushes widgets on a real
  change.

## R3

- `hasWindowReset` and `effectiveUtilization` take the reading's `capturedAt`. A window
  counts as reset only when `capturedAt < resetsAt <= now`, the same rule as the Mac's
  `clearedIfReset`. An unknown `capturedAt` counts as before the reset, as it does on the Mac.
- The popup passes each web or native snapshot's `capturedAt`; the badge passes the
  snapshot's.
- One D2 test used a reading taken exactly at its reset time. The Mac keeps that reading, so
  the test data moved to a reset 30 s after the reading.

## R4

- `sendRevokeNotice` now:
  1. marks a revoke as under way
  2. drops a pending debounced send
  3. waits for the in-flight send and its queued follow-up
  4. only then sends `clearWebSnapshots`
- From step 1 the bridge treats the revoked consent record as gone. It is matched by its
  `grantedAt` until the popup's storage clear lands, and a later grant gets a new
  `grantedAt`, so syncing resumes.
- Every write in `doSend` goes through `storageSetWithConsent`, which re-checks consent and
  the revoke flag right before writing. Covered writes: `pendingRequestedActions`,
  `nativeSnapshots`, `providerVisibility`, `providerOrder`, `lastBridgeRefresh`, `bridgeState`.
- The chrome mock gains `storage.local.clear` and a different `grantedAt` per mock.
- All four new tests fail on the old code. The first one hung there before I added a
  `finally` that releases the held send.
- **Still not covered:** `background.ts` bounds the wait at 5 s (`REVOKE_NOTICE_TIMEOUT_MS`).
  If the in-flight host takes longer, the popup clears storage first, but the revoke is
  still sent after the in-flight host, so the Mac-side order holds.

## R5

- **Cask:** the 8 C7 channel paths are added to `zap` in `Casks/tokenomics.rb`.
- **Uninstaller:** `NMHManifestInstaller.allManifestURLs` is now the one list `removeAll`
  iterates, which is what `UninstallService.removeBrowserManifests` calls. The "eight
  manifests" comment in `UninstallService.swift` is fixed.
- **Tests:**
  - One installs a manifest at every path the installer can write, uninstalls, and checks
    that no `com.tokenomics.bridge.json` is left under the fake home.
  - The other reads `Casks/tokenomics.rb` and checks that every installer path is in `zap`.
- **Owner action:** the tap repo's copy
  (`/opt/homebrew/Library/Taps/rob-stout/homebrew-tap/Casks/tokenomics.rb`) needs the same 8
  lines. I didn't touch it; it syncs at the next release via `publish.sh`.

## R6

- **The hook:** `UninstallViewModel.stopWriters` runs once, inside the run's task, before
  `run` starts. The app sets it at launch (`MenuBarLabel.onAppear`, where the view model and
  the app delegate's services meet). Tests leave it nil or set a fake.
- **What it stops:**
  - `UsageViewModel.shutDownForUninstall()`: stops polling and the activity and network
    monitors, blocks widget writes, and blocks any later `startPolling`.
  - `MacSideStateExporter.shutDown()`: cancels the heartbeat and the pending write. Every
    later write, `markStopped` included, becomes a no-op. A write already running finishes
    first, because of actor isolation.
  - `WebCompanionService.stopWatching()`.
- **No folder recreation on read:** `BridgeFileIO.containerURL(creatingIfNeeded:home:)`. The
  Mac app's reads (`WebCompanionService.sourceDirectories`) pass `false`. The exporter, which
  is created at launch before the watcher starts, still creates the folder. The Chromium host
  is unchanged.
- **Unchanged:** the quit-time sweep, and the lifecycle rules. Held ⌘Q, closing the window
  mid-run and the check-off pacing all still pass their existing tests, plus a new held-quit
  test with the hook set. No test runs a real uninstall.
- **Still not covered:**
  - The Chromium host can still run during the uninstall. The extension's heartbeat launches
    it from the app bundle until the bundle is trashed and the manifests are removed, and
    `containerURL()` there creates the folder and writes `ext-side.json`. The quit-time sweep
    removes that.
  - A crash or force-quit on the done screen still leaves no second sweep.

## R7

- `UsageViewModel` numbers each provider's fetches with `beginFetch`. `applyFetched` drops a
  result once a fetch that started later has been applied.
- A superseded success also skips `cacheUsage`, notification evaluation and the bridge
  export. It is checked after the fetch and again after the export's await.
- `fetchProvider` (used by the poll loop, network-restored retry and stale refresh),
  `fetchAllProviders` (Refresh) and `refreshBridgeProviders` all go through it.
- Two of the three new tests fail on the old code. The in-order test passes on both, as it
  should.
- **Note:** if the older fetch finishes first it still applies, and the newer one replaces
  it on arrival. While that happens `isLoading` can read false with a fetch still running.
  That's cosmetic, and R14 is related.

## Notification ordering

- `NotificationService.deliver` is now one serial chain: each delivery task waits for the one
  before it. `waitForDeliveries` waits for the end of the chain, including deliveries queued
  while it waits.
- Commit e1e5871 had changed the test helper to wait between values. It is back to firing
  values back to back.
- `testBackToBackAlerts_postInOrder` uses a center whose next permission check is slow. It
  fails on the old code (5 of 5 iterations) and passes on the new.

## R8–R14

Untouched, as asked. They are notes for the owner; see `review-final.md`.

## Verification

- **Swift full suite** (`xcodebuild test`, Tokenomics scheme): 956 passed, 3 skipped,
  0 failed. The baseline was 940 / 3 / 0.
  - The first full run had one failure: `ConnectorViewModelTests
    .testPrimaryTapCatchesAStepThatChangesAfterAnAwait`, which waits for a 1 s window.
    That code is untouched. The test passed 20 of 20 iterations on its own, and the next two
    full runs were clean.
- **20 iterations, all passing:**
  - `NotificationServiceTests`, `FetchOrderingTests`, `MacSideStateExporterAuditTests`,
    `WidgetWriteTests` and `WebCompanionServiceTests`, run together.
  - The three new `UninstallViewModelTests`.
  - `UninstallViewModelTests` + `UninstallCheckOffTests` run on their own.
- **Older uninstall tests flake under load.** When run alongside other test classes for 20
  iterations, some older uninstall tests fail now and then. They wait with a fixed 10-yield
  `settle()`.
  - The same happens on the baseline `fix/bug-audit` (c65aa5a), not just this branch. With
    the same class mix it failed in both of two runs: `testQuitWhileWorkingWaitsForTheRun`
    and `UninstallCheckOffTests.testClosingTheWindowStillWaitsForTheWork`.
  - On this branch the same mix failed `testDoneQuits` and `testClosingTheDoneWindowQuits`
    once each.
  - I didn't change `settle()`, since that would be outside scope. The new hook tests use
    more turns.
- **Extension:** `npm run typecheck` is clean and `npm test` gives 372 passing, 0 failing
  (baseline 361). `dist`, `dist-store` and `dist-safari` all built; I deleted the store zip
  the build wrote.
- **Other builds:**
  - `TokenomicsBridge` builds.
  - `TokenomicsSafari` builds unsigned (`CODE_SIGNING_ALLOWED=NO`), which compile-checks the
    Safari handler's use of the changed `BridgeCore`.
- **Not verified live:** no real uninstall, browser, widget or bridge run (per the rules).
  These were not exercised on a real Mac:
  - the Safari banner
  - the widget reload rate
  - the R4 ordering against real host processes
