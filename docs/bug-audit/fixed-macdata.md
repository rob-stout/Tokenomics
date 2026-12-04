# Package MACDATA — what was fixed

Branch `fix/audit-macdata` (from `fix/bug-audit`, with `fix/bug-audit` merged in at
`8db4c94` to pick up the bridge exporter API and the UI agent's view-model changes).
Verdicts, severities and suggested fixes follow the latest audit round for each ID.

Full suite after the merge and all fixes (`xcodebuild test`, Tokenomics scheme, private
derived data): **926 passed, 3 skipped, 0 failed** (baseline before this package: 805 / 3 / 0;
919 / 3 / 0 right after the merge).

## Status by ID

| ID | Status | Commit(s) | Test(s) added | Notes |
|---|---|---|---|---|
| A4 | FIXED | 34addc2, 6667fcc | `WindowUsageTests.testClearingPassedResets_*`, `UsageViewModelStateTests.testPassedReset_isEmptiedForRealResets`, `testPassedRunOutEstimate_isKeptForPrepaidCredits`, `testReadingTakenAfterItsResetTime_isKept` | A window whose reset passed after it was read is emptied ("Reset — refreshing…") in stored state before every fetch, in failed-fetch branches and in the launch cache, so every surface follows. Runway/Stability are exempt (their `resetsAt` is a run-out estimate). A reading taken after its own reset time is kept (late rollover, Copilot's day-granular reset). |
| A2-3 | FIXED (state) | 34addc2 | `testDataAge_isOldestReadingShown_notNewest`, `testRefreshProblemNote_*` | `lastSynced` (footer) is now the oldest reading among the selected tab's visible pools. New `refreshProblemNote(for:)` gives "Couldn't refresh · last read 40m ago" — needs a view to show it (see below). |
| A2 | FIXED | 95f4a82 | `CodexSessionReaderTests.testCodex_prefersMostRecentlyWrittenSession`, `testCodex_comparesEventTimes_notJustFileTimes` | Files from the last 7 day folders ordered by mtime; top 3 compared by event timestamp. `CodexProvider(home:)` seam. |
| A3 | FIXED | 95f4a82 | `testCodex_tailStartingMidCharacter_stillParses`, `testCodex_rateLimitLineOutsideTail_widensWindow` | Bytes before the first newline dropped, lenient UTF-8 decode, tail widened 16 KB → 128 KB → 1 MB → 8 MB. |
| M3-4 | FIXED | 95f4a82 | `testCodex_tokenCountWithoutMainLimitInTail_keepsWindow` | Only a main windowed rate-limit line ends the scan; plan no longer flips to Free. |
| A2-1 | FIXED (data side) | 95f4a82 | `testCodex_neverStepsBackToOlderReading` | Codex never returns a reading older than the last one it returned, so no one-poll dip reaches the notifier. The notifier-side guard (celebrate only after the stored reset) is the UI package's. |
| A1 | FIXED | 08179fa | `ConnectionVerdictTests` (transient errors, 401, Copilot 403/404, ElevenLabs/Runway/Stability checks) | Shared `ConnectionVerdict`: 401 → `.authExpired` (keeps "API key no longer works"), Copilot 403/404 and an unreadable Cursor token → `.installedNoAuth`, everything else → connected under the cached plan. Runway/Stability gained key-reader/fetcher seams. |
| Connector/poll gap (round 3) | FIXED | 08179fa | `testRunway_401ForKeySwappedMidRequest_retriesWithStoredKey`, `testRunway_401ForStoredKey_staysRejected` | Runway/Stability retry once with the stored key when a 401 comes back for a key that's no longer stored. |
| A7 | FIXED | 0360d7c | `PollingServiceTests.testSlowProvider_doesNotDelayOthers`, `testHungProvider_doesNotStopLaterTicks_andIsNotStacked`, `TimedProcessTests` | Each due provider runs in its own task; within `PollingService`'s loop a provider still fetching is skipped, not stacked. That guard covers the loop only: the network-restored retry, the popover's stale refresh and Refresh fetch directly, so two fetches of one provider could overlap and the older could overwrite the newer. Fixed separately in review finding R7 (`fixed-review.md`): every fetch is numbered and an older result is dropped. `gh`/`sqlite3` via `TimedProcess` (5 s kill timer, off the cooperative pool). 20 s request timeouts. Popover stale refresh runs concurrently. |
| A6 / B5 (A2-7) | FIXED | f87005a | `WidgetWriteTests.testWrite_identicalPayload_doesNotRewrite`, `testUpdatedAt_isOldestReading` | Sorted-key encoding; identical bytes skipped the write and the timeline reload. As first shipped this almost never fired: every successful poll stamps a new `lastSynced`, so the bytes changed each minute, and `WebCompanionService` still reloaded timelines on every `ext-side.json` heartbeat. Fixed in review finding R2 (`fixed-review.md`): the comparison ignores read times (refreshing them once they are 15 min old), and the web-companion reload fires only on a content change. The test named here was replaced by `testWrite_unchangedNumbers_newReadTime_doesNotRewrite`, which moves the read time between polls. Each entry carries `lastSynced`; `updatedAt` = oldest, so the existing widget label now shows data age. |
| M3-2 | FIXED | 79d5192 | `UsageViewModelStateTests.testDisconnect_runway_isNotConnectedAndDropsNumbers`, `testPoll_notAuthenticated_rederivesInsteadOfStayingConnected` | New `disconnect(_:)`; `redetectProviders` re-checks connected API-key providers whose key is gone (so today's button already works for Runway/Stability); `.notAuthenticated` from any provider re-derives. Adds `UsageViewModel(providers:)` seam + `StubUsageProvider`. |
| A16 | FIXED (defensive) | c522cd6 | `UsageDataTests.testDecode_ultraShape_nullFiveHour`, `testDecode_missingWindowsAndNullUtilization_fallBackToLimits`, `testMap_noWindowsAnywhere_throwsDecodingFailed` | `five_hour`/`seven_day` optional, null `utilization` → 0, weekly promoted when there's no session, `limits[]` fills missing keys. Live shape still unverified (owner's live check). |
| A5 | FIXED | 179a676 | `PollingServiceTests.testIdleFloor_doesNotApplyToLocalProviders` | Idle floor applies only to network providers (> 60 s interval). `ActivityMonitor` also watches `~/.codex/sessions` and `~/.gemini/tmp`. |
| A8 | FIXED | 5e92b6f | `ClaudeProviderTests.testFetchAfterCheckConnection_reusesValidatedSnapshot`, `UsageViewModelStateTests.testPoll_notConnectedToConnected_fetchesNumbersAtOnce` | Claude reuses the connection check's reading once (≤ 60 s). Not-connected → connected fetches numbers in the same poll / re-detect. Whether launch actually 429'd remains a live question; the double request is gone either way. |
| A9 | FIXED | 977ce58 | `GeminiSessionReaderTests.testNextMidnight_onFallBackDay_*`, `_onSpringForwardDay_*` | Pacific-calendar day add. |
| A10 | FIXED | 977ce58 | `testGemini_ignoresFilesModifiedBeforeMidnight_andBadMessages` | Files last written before Pacific midnight are skipped; messages decoded leniently. |
| A12 | FIXED | a8135e7 | `CopilotProviderTests.testFreeResetDate_isCalendarIndependent`, `testFreeResetDate_drivesTheFreeSnapshot` | One formatter pinned to Gregorian / en_US_POSIX / UTC for free and paid. Other parsers already use `ISO8601DateFormatter` (fixed Gregorian). |
| A13 | FIXED | 670848b | `testDemoOff_providerUserDoesNotHave_isNotLeftConnected` | Demo off re-seeds from cache, then detection, then fetch (or starts polling if demo was on at launch). |
| A14 | FIXED (balance-history part) | 49e5a6d | `RunwayProviderTests.testResetIfKeyChanged_*`, `testRecordBalance_afterKeyChange_startsNewCycle` | History stores a short SHA-256 fingerprint of the key (never the key); a different key starts a new cycle; legacy histories are adopted. Tri-state Keychain read: not in scope per round 2. |
| A2-2 | FIXED (state side) | 8431abd | `testUsageToKeep_unavailable_dropsFrozenNumbers`, `testMenuBar_onlyProviderUnavailable_isError_notLoading` | `.unavailable` drops usage and counts as "needs action" (menu bar `.error`, widgets write). `unavailableReason(for:)` exposed for the popover. |
| A2-5 | FIXED | 04004aa | `testNetworkRestored_onlyOfflineToOnlineCounts`, `testProvidersToRetry_areConnectedOnesWhoseFetchFailed` | New `SystemEventMonitor` (didWake + `NWPathMonitor`): wake → `noteActivity`; offline → online → re-detect + retry failed providers. Whether the wake tick beat Wi-Fi is still a live check; the fix is right either way. |
| M3-5 | FIXED | 670848b | `testLaunch_cachedProvider_isVisibleBeforeDetection`, `testDetection_correctsASeededProviderThatIsGone` | Cached providers seed as `.connected(plan: cached)`; `detectProviders` runs concurrently. |
| C4 (handed over) | FIXED (Mac data side) | cee3b56 | `testHidingOrSigningOut_clearsExportedNativeSnapshot` | Exported native snapshot cleared whenever a provider stops being connected (poll, detection, re-detect, Claude keychain path), on hide, and on Disconnect; a hidden provider's polls don't re-export it. The extension must still replace (not merge) its stored map — EXT package. |
| B2-3 (handed over) | FIXED | cee3b56 | `testWidgets_emptyListWrittenOnlyAfterDetection` | After the first detection, an empty list is written; hiding a provider pushes widgets at once. |
| A11 | SKIPPED | — | — | NEEDS-LIVE-CHECK: whether cursor.com answers an expired session with 401 or 403. No change is right both ways. |
| A15 / B2-5 | SKIPPED | — | — | Owner decision (Smart-mode ranking). Not in this package's list. |
| A2-6 | SKIPPED | — | — | Owner decision (per-model weekly caps display-only, `2aa71e0`). |

Counts: 24 FIXED (of which 5 are partial-scope by design: A2-3 and A2-2 state side, A2-1 data
side, A14 history part, C4 Mac side), 0 PARTIAL beyond those scope notes, 3 SKIPPED (A11, A15/B2-5, A2-6).

## View changes the UI needs (state is exposed; nothing here edits views)

1. **A2-3:** under each pool in the popover, when `viewModel.refreshProblemNote(for: id)` is
   non-nil, show it as a one-line caption (e.g. "Couldn't refresh · last read 40m ago"). Today
   `PopoverView` only shows `errorView` when `usage == nil`.
2. **A2-2:** in `PopoverView.providerContent`, add a branch for `viewModel.unavailableReason(for: id)`
   that shows the reason (plus "Choose plan" for Gemini) instead of the loading spinner. Usage is
   now nil in that state, so without this branch the tab falls to `loadingView`.
3. **M3-2:** `AIConnectionsView.disconnectButton` should call `Task { await viewModel.disconnect(provider) }`
   instead of deleting the credential itself and calling `redetectProviders()`. Runway/Stability
   already work with the current button; a PAT-only Copilot only updates on the next poll until this
   change lands.
4. **A4:** an emptied window carries `sublabelOverride = WindowUsage.resetPendingText`
   ("Reset — refreshing…") and `resetsAt = .distantFuture`; no change needed unless the UI wants
   different styling for it.
5. **A6/B5:** `WidgetSnapshot.ProviderEntry.lastSynced` is available if the widget should show a
   per-row age; the header already shows the oldest via `updatedAt`.
6. **A2-1 (notifier side, UI package):** with the Codex reader fixed the false drop no longer
   happens; round 2's defence-in-depth (celebrate only once the stored `resetsAt` has passed) is still
   the NotificationService owner's call.
