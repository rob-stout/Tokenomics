# Package MACUI: what was fixed

Branch `fix/audit-macui` (from `fix/bug-audit`), 2026-12-04. Not pushed.

Verification: full `xcodebuild test` on the Tokenomics scheme: **841 tests, 838 passed,
3 skipped, 0 failed** (baseline 805 passed, 3 skipped). The `TokenomicsWidgets` target
builds on its own.

Follow-up (after merging `fix/bug-audit`, which already held the other three packages; a fast-forward, then
the commits in "Follow-up" below): after the merge alone, 926 passed / 3 skipped / 0 failed;
with the follow-up commits, **933 tests, 930 passed, 3 skipped, 0 failed**. Widget target
builds. No real notification was posted, the installed app was not launched.

## Status per ID

| ID | Status | Commit | Test added | Notes |
|----|--------|--------|------------|-------|
| B1 (high) | FIXED | e45a3dd | `ConfettiViewTests.testWaitUntilFinished_returnsWhenCancelled` | Wait loop returns when `Task.sleep` throws (cancelled). |
| B4 = A2-4 | FIXED | 27409f3 | `NotificationServiceTests.testAlert_notRepeatedAfterRelaunch`, `_firesAgainInNewWindowAfterRelaunch`, `_pastResetTimeRepeated_doesNotRefire`, `_rollingResetTime_doesNotRefire` | Alert state persisted in `AppDefaults.store` (key `notificationAlertStates`) with the window's `resetsAt`. Cleared only when the stored reset time has passed **and** the provider reports a later one (rolling windows creep forward; some sources keep a past reset time until a new session). |
| A2-8 | PARTIAL | 27409f3 | Every hysteresis test now asserts `add` calls on `FakeNotificationCenter` | Notification tests fixed as asked. The other no-assert/tautological tests round 2 lists (`UsageServiceTests.testResetRateLimit_clearsState`, `MacSideStateExporterTests.testLastWrittenAt_isNilBeforeFirstWrite`, `WidgetBrandLayoutTests` caps, `SettingsServiceTests.testTogglePin_*`) are in the data/bridge agents' areas and were left. The seam changed: `NotificationCenterProtocol.notificationSettings()` became `authorizationStatus()` (UNNotificationSettings has no public init). |
| B9 (narrow) | FIXED | 27409f3 | `testCelebration_skippedWhenAlertsOff`, `testCelebration_postsResetBannerWhenAlertsOn` | The celebration screen is no longer queued when that provider's alerts are off. Exhaustion is still tracked. Hidden providers are not filtered (round 2: alerts for hidden providers are by design). |
| B7 | FIXED | 7374eae (app), 151402f (small widget) | `DeepLinkRouteTests` | `tokenomics://open` opens the popover 0.3 s after activating (same beat as `ShowUsageIntent`). Small widget now has the same `widgetURL`. The popover actually opening is a manual check. |
| B6 | FIXED | 7374eae, cbdff0f | `RefreshThrottleTests` | New `RefreshThrottle`: widget ↻, `tokenomics://refresh`, the Refresh intent and ⌘R are dropped while a fetch runs or within 60 s of the last refresh. The popover's refresh button always runs (and starts the gap). Group by Company now calls `groupingDidChange()` (rewrites the widget file) instead of `refresh()`. |
| B2-2 | FIXED (hide) | 151402f | none (Edit Widget sheet; manual check) | Chose the smaller change: `SelectProviderIntent.parameterSummary` shows the Provider picker only for `.systemSmall` (`When(widgetFamily:)`). Splitting the widget kind would remove every placed medium/large widget; filtering medium/large would suddenly shrink widgets that already have a provider saved. |
| B2 | FIXED | 36f2d8f | `ProviderReorderTests` (every slot to every slot, hidden ids interleaved) | `moveProvider` maps the visible slot into the full order via `reorderedProviderOrder(moving:toVisibleIndex:visible:order:)`. |
| B3 | FIXED | 2f2080b | `PopoverActiveBrandTests` | `activeBrand(selected:enabled:)` plus `.onChange(of: enabledBrands)`. |
| B8 | FIXED | 359c4fe | none (Sparkle callback) | `standardUserDriverWillFinishUpdateSession` → `AccessoryPolicy.restoreIfNoWindowsRemain()`. Checked in the Sparkle source: `dismissUpdateInstallation` calls the delegate, then closes its windows in the same turn; the policy check runs a turn later, so Sparkle's windows don't keep the app `.regular`. |
| B10 | PARTIAL | 05ad4ae | `MenuBarLabelTextTests` (B10 cases) | Menu bar: all-hidden now shows empty rings, not the red triangle. Left as is on purpose (coordinator, follow-up item 5): the popover still shows `LoginView` ("Connect a provider") when everything is hidden. New copy is Rob's call; it's on the owner-review list. |
| B11 | FIXED | 05ad4ae | `MenuBarLabelTextTests` (B11 cases) | Tooltip / VoiceOver label uses each window's label. |
| B13 | FIXED | 359c4fe | none (private API) | `responds(to: "statusItem")` checked before `value(forKey:)`. |
| B2-3 | SKIPPED | — | — | The fix is in `UsageViewModel.pushToWidgets`, which the data agent owns and is rewriting for B5/A6 (write only on change). Suggested change for them: write an empty snapshot once detection has finished and `visibleProviders` is empty (factor the guard into `shouldWriteWidgets(entries:needsReauth:detectionDone:)`). |
| B2-4 | PARTIAL | 151402f | `SmallWidgetResolutionTests` (reset-line cases) | Text fixed: past reset reads "Resetting now" (as the popover says), day-away resets read "Resets tomorrow" / "Resets Mon" instead of "Resets in Tomorrow". Not done: drawing the ring at 0% after the reset time passes. The popover keeps the last percentage in that state, and some sources report a passed reset time while usage is still real, so 0% would be a guess. Done in the widget view, not in `WidgetDataStore.shortTimeUntilReset` (data agent's file). |
| M3-6 | FIXED | 151402f | `SmallWidgetResolutionTests` (resolution cases) | A small widget set to a provider that isn't in the snapshot says "<Provider> is hidden or not connected" instead of "Open Tokenomics to sync". |
| Accessibility labels (footer refresh, gear) | FIXED | 15812d9 | none | "Refresh"; "Settings" / "Settings, update available". |
| B12 (live check) | PARTIAL (defensive) | 9e61c08 | none | Toggle no longer unregisters when its value is moved to match the system; re-reads state when Settings opens; opens System Settings → Login Items if turning it on leaves it awaiting approval. Live check still useful: does `register()` leave `.requiresApproval`? |
| B14 (live check) | PARTIAL (defensive) | 15812d9 | none | Each tab is one accessibility element with its name, `.isButton`, `.isSelected` and a press action. Full Keyboard Access focus (needs real `Button`s) not changed. |
| B2-6 (live check) | PARTIAL (defensive) | 359c4fe | none | Share link activates the app first and anchors the picker to the main menu bar item when it exists (falls back to the old first-visible-window). Cold launch can still find no status item yet. |
| B2-7 | SKIPPED | — | — | Round 3: leans refuted. |
| A15 / B2-5 | SKIPPED | — | — | Owner decision (Smart-mode ranking). |

Totals: 13 FIXED (B1, B4/A2-4 counted once, B9, B7, B6, B2-2, B2, B3, B8, B11, B13, M3-6,
accessibility labels), 6 PARTIAL (A2-8, B10, B2-4, B12, B14, B2-6), 3 SKIPPED
(B2-3, B2-7, A15/B2-5).

## Follow-up (view/app side of other packages' fixes)

| ID | Status | Commit | Test added | Notes |
|----|--------|--------|------------|-------|
| A2-3 (view) | FIXED | c607f2d | none (view branch; state tested by the data package) | Each pool's card shows `refreshProblemNote(for:)` as a caption under the bars, same style as the browser-reading note (`.caption`, `.tertiary`). |
| A2-2 (view) | FIXED | c607f2d | none (view branch; state tested by the data package) | New `unavailableView`: the reason from `unavailableReason(for:)` in the coming-soon notice layout, plus a "Choose your Gemini plan" button for Gemini CLI that opens the existing plan setup. Replaces the endless "Loading usage data..." spinner. |
| M3-2 (view) | FIXED | 0ec4700 | none (covered by the data package's `disconnect` tests) | Disconnect calls `viewModel.disconnect(_:)` for API-key providers and Copilot. |
| C3 (app) | FIXED | 5148371 | `MacSideStateExporterAuditTests.testMarkStopped_readsAsNotRunningAtOnce`, `BridgeStopOnQuitTests` | `applicationWillTerminate` → new `MacSideStateExporter.markStopped()`: cancels the heartbeat and pending write, writes `heartbeatAt` = 1970 (nil would read as "unknown", not "not running"), waits up to 1 s. Skipped once an uninstall has started (`phase != .confirming`): the uninstall deletes the Bridge folder and the write would recreate it. `applicationShouldTerminate`'s hold is untouched; `applicationWillTerminate` only runs after it lets the quit go. |
| B10 leftover | LEFT (owner review) | — | — | See B10 above. |


## Needs other agents (described, not done)

- **Bridge agent, C3:** the heartbeat keeps running during an uninstall, between the Bridge
  folder being deleted and the quit, so a beat in that window could recreate it. Stopping
  the heartbeat when the uninstall starts would close that gap (e.g. call `markStopped()`-like
  cancel without the write).

- **Data agent, B6:** the throttle sits at the entry points. A per-provider "skip if fetched
  less than `min(pollInterval, 60 s)` ago" inside `refresh()` would also cover the error-view
  "Check Now" button and the extension-triggered path. Not required for this fix.
- **Data agent, B2-3:** see the table.
- **Bridge agent:** `WebCompanionService.onRefreshRequested` posts
  `.tokenomicsBridgeRefreshRequested` directly. Round 2 found it's never invoked; if it ever
  is, route it through `RefreshThrottle.requestRefresh()`.

## What the user will see differently (for Rob's review)

1. **Widget tap opens the popover** (small, medium and large). Before: nothing visible.
2. **Edit Widget on medium/large** no longer shows a Provider picker; the summary reads
   "Every connected provider". Small widget: "Show <provider>".
3. **Small widget, provider hidden or signed out:** "Cursor is hidden or not connected"
   (same `NoDataView` style, new text).
4. **Small widget reset line:** "Resetting now" instead of "Resets in Now"; "Resets tomorrow" /
   "Resets Mon" instead of "Resets in Tomorrow" / "Resets in Mon".
5. **Quick repeat refreshes are ignored** for 60 s (widget ↻ still spins, data doesn't
   re-fetch). Spotlight/Shortcuts Refresh answers "Usage was refreshed moments ago." when
   dropped. ⌘R in the popover is throttled the same way; the footer button is not.
6. **Group by Company** switch no longer spins the refresh arrow or replays the bar build-in
   (it no longer refreshes).
7. **Threshold alerts** no longer repeat after relaunch; **celebration screen** no longer
   appears for providers whose alerts are switched off.
8. **Menu bar with every provider hidden:** empty rings instead of the red triangle.
9. **Menu bar tooltip:** "Claude: 5-Hour Window 40% | 7-Day Window 10%" instead of
   "Claude: 5hr 40% | 7day 10%" (longer; uses each window's label).
10. **Launch at Login:** turning it on when macOS needs approval opens System Settings →
    Login Items.
11. **Share link** picker appears anchored to the menu bar icon.
12. **Popover tabs** stay on a visible brand after hiding the open one.
13. **Failed refresh over old numbers** (A2-3): caption under the pool's bars, text from the
    data layer: "Couldn't refresh · last read 40m ago" (or "Couldn't refresh" with no sync time).
14. **Unavailable provider** (A2-2): instead of "Loading usage data..." the tab shows the
    provider's reason, e.g. "Personal Google accounts no longer work with Gemini CLI", with
    the chart icon used by the coming-soon notice; for Gemini CLI a small bordered button
    "Choose your Gemini plan" (same words as the plan setup screen's title).
15. **Disconnect** (M3-2): a Copilot connected only by a saved token disappears from
    Connections at once instead of on the next poll.
16. **Browser extension after quitting the Mac app** (C3): says the Mac app isn't running
    straight away instead of up to 5 minutes later. Not after Uninstall.
17. **Still open, B10:** every provider hidden → the popover says "Connect a provider".
    Needs new copy from Rob.

## Manual checks (Rob)

- Tap the body of a small and a medium widget: the popover opens.
- Edit Widget on small (picker shown) and medium/large (no picker).
- With onboarding open: popover → Settings → Check for Updates → dismiss. Dock icon stays.
- B12: switch Tokenomics off in System Settings → Login Items, then turn the toggle on in
  the popover. Expect System Settings to open; the toggle shouldn't flip back by itself
  removing the Login Items row.
- B14: VoiceOver with 4+ brands, VO-arrow through the tab bar; tabs are named and VO-Space
  switches them.
- B2-6: with the popover closed, tap the medium widget's share link.
- A2-2: with Gemini CLI signed in with a personal Google account and plan Free, the Gemini
  tab shows the reason and the button (not a spinner); the button opens plan setup.
- C3: quit Tokenomics with the extension popup open (or reopen it): "Mac app isn't running"
  shows at once. Quit is not noticeably slower.
