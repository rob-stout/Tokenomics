# Bug audit, round 1, area B: app UI and system integration

Branch `fix/bug-audit`, read-only audit, 2026-12-04. No source file was changed.
Scope: `Tokenomics/App/`, popover/settings/about/menu-bar views, DesignSystem components,
`StatusItemPresenter`, `NotificationService`, `LaunchAtLoginService`, `UpdaterService`,
`FeatureFlags`, deep links, `TokenomicsWidgets/` and the app → widget hand-off, `project.yml`.

Two findings were confirmed with throwaway scripts in the session scratchpad (`audit-b/spin.swift`,
`audit-b/move.swift`). The rest were checked by reading the code, and each one says how sure it is.

Summary: 1 high, 6 medium, 7 low.

---

## B1: high. A confetti burst that is dismissed early keeps a CPU core busy until the app quits

- **Where:** `Tokenomics/Views/DesignSystem/ConfettiView.swift:30-36` (the `.task` loop), used by `ResetCelebrationView.swift:48` (popover) and `ConnectorView.swift:39` (onboarding).
- **What's wrong:** `while !simulation.isFinished { try? await Task.sleep(for: .milliseconds(250)) }`. Only `simulation.advance(...)` sets `isFinished`, and the `TimelineView` calls it on every frame. When the view goes away, SwiftUI cancels the `.task`. From then on `Task.sleep` throws straight away, `try?` swallows the error, nothing advances the simulation, and the loop spins with no exit.
- **Scenario:** a "ready again" reset fires and the popover shows the celebration. The user clicks **Let's go** within about 2 s, before every piece has landed. A second way in: the user closes the popover while it's playing, the `TimelineView` stops ticking, and the 4 s auto-dismiss (`PopoverView.swift:136`) then removes the view. The same happens if the onboarding "connected" screen is closed during its confetti. After any of these, Tokenomics sits at about 100% CPU on the main actor until it's quit. The UI still works, so the only signs are a warm Mac, the fan and battery drain. That would explain why hand testing missed it.
- **How sure:** high for the loop. I copied the exact loop into a script, cancelled the task after 0.3 s and left `isFinished` false. It ran about 79,000 iterations a second and used about 130% CPU for the full 10 s window. Other main-queue work still ran, which matches "UI not frozen". I didn't reproduce it in the running app, which the audit rules forbid.
- **Fix:** exit the loop when the task is cancelled, e.g. `while !simulation.isFinished && !Task.isCancelled`, or `do { try await Task.sleep(...) } catch { return }`.

## B2: medium. Cmd-drag reordering of tabs lands in the wrong slot, and some slots can't be reached (Group by Company off)

- **Where:** `Tokenomics/Views/ProviderTabView.swift:116-126` passes `target`, an index into the **visible** tab list. `Tokenomics/ViewModels/UsageViewModel.swift:709-717` (`moveProvider`) uses that number as an index into `orderedProviders`, which holds **every** provider, hidden and unconnected ones included.
- **Scenario:** order `[claude, chatgpt (not connected), codex, geminiConsumer (no), gemini, copilot]` gives visible tabs `Claude | Codex | Gemini | Copilot`. The user Cmd-drags Claude onto Gemini (slot 2) and Claude stops at slot 1. Dragging Claude to the last slot also leaves it at slot 1. The repeated `onChanged` calls then hit the `fromIndex == toIndex` guard, so the tab sticks. The brand tab path (`moveBrand`) maps its indices correctly, so this only affects people who turned **Group by Company** off.
- **How sure:** high. I reproduced it with a script that copies `moveProvider` and the tab bar's target math: before `[claude, codex, gemini, copilot]`, after a drag to slot 2 `[codex, claude, gemini, copilot]`, and after a drag to slot 3 unchanged.
- **Fix:** have `moveProvider` turn the visible index into a full-order index (insert before or after the visible provider currently at `toIndex`), as `reorderedProviderOrder` already does for brands.

## B3: medium. After hiding the brand that's currently open, the popover shows "Connect a provider" with no tab selected

- **Where:** `Tokenomics/Views/PopoverView.swift:228` (`let activeBrand = selectedBrand ?? brands.first`), with `selectedBrand` re-synced only on `didBecomeKey` (`PopoverView.swift:104-117`).
- **What's wrong:** `selectedBrand` is the view's `@State`. `setHidden` (`UsageViewModel.swift:656-670`) moves `selectedTab` off a hidden provider, but nothing moves `selectedBrand`. The brand passed to `brandBody` can therefore be one with no visible pools, which falls through to `LoginView`.
- **Scenario:** Group by Company is on (the default). The user is on the Gemini tab and opens Settings → AI Connections. They switch Gemini (app) and Gemini CLI off, then tap back. The tab bar shows Claude and ChatGPT with neither highlighted, and the body says "Track your AI usage limits. Connect a provider…" even though providers are connected. Closing and reopening the popover fixes it. Visibility changes that arrive from the extension while the popover is open hit the same path.
- **How sure:** high, from reading the code. Not run.
- **Fix:** when `enabledBrands` changes, fall back to `brands.first` whenever `selectedBrand` isn't in it, or validate it at the `activeBrand` line.

## B4: medium. Threshold alerts fire again after every relaunch while usage stays above the threshold

- **Where:** `Tokenomics/Services/NotificationService.swift:85` keeps `alertStates` in memory only. Compare `exhaustedWindows`, which is persisted for the same reason (`:180-181`).
- **Scenario:** Claude's 5-hour window is at 85% and the threshold is 80%, so the user gets "Claude 5-Hour Window at 85%". Then the app restarts: a Sparkle update install, logout/login with Launch at Login on, a crash, or a manual quit and reopen. The first poll finds the state `.idle` at 85%, and the same alert fires again. At 100% the user gets "at 100% / You've hit your usage limit" again after each restart. Long windows (7-day, monthly) can sit above the threshold for days, so this repeats on every launch in that time.
- **How sure:** high, from reading the code. The stable identifier only replaces the earlier banner in Notification Center; a new banner still shows.
- **Fix:** persist `alertStates`, or the alerted window keys together with the window's `resetsAt`, in UserDefaults, the same way `exhaustedWindows` is persisted.

## B5: medium. Widget and popover "Updated …" times reflect the last write, not the age of the data, and widget-data.json is rewritten and every timeline reloaded several times a minute

- **Where:** `UsageViewModel.swift:986` (`fetchProvider` always calls `pushToWidgets()`), `WidgetDataStore.swift:229` (`updatedAt: Date()`) and `:298` (`reloadAllTimelines()` on every write). Popover side: `UsageViewModel.lastSynced` (`:332-336`) takes the newest `lastSynced` across all providers.
- **What's wrong:** the polling loop calls `fetchProvider` for every registered provider. About 10 of them (Codex, Gemini CLI and the 8 web pools) are due every 60 s while the user is active, whether or not they're connected. Each call rewrites the widget file with a fresh `updatedAt` and asks WidgetKit to reload all timelines, even when nothing changed. `refreshBridgeProviders` avoids this on purpose ("would burn WidgetKit's budget"); the poll path doesn't.
- **Scenario A (misleading freshness):** the laptop is offline, or Claude is in a 429 backoff for an hour. Claude's numbers in the widget are hours old, but the medium/large widget header says "1 min" because some other provider's poll rewrote the file. The popover footer says "Updated just now" for the same reason: the Codex local file read succeeds every minute.
- **Scenario B (stale widgets, likely):** about 10 `reloadAllTimelines` calls a minute from a background accessory app can use up WidgetKit's daily reload budget early in the day, after which widgets stop updating. The comment at `TokenomicsWidgets.swift:43` ("reloadAllTimelines() is unreliable…") could be this symptom.
- **How sure:** high that the writes, reloads and timestamps behave as described (read). Medium on the budget effect, which I inferred and didn't measure.
- **Fix:** write and reload only when the entries actually change (compare them with the last written snapshot). Stamp each entry with its own `lastSynced`/`capturedAt`, show the oldest one, and do the same in the popover footer.

## B6: medium. Widget ↻, `tokenomics://refresh` and the Spotlight Refresh intent call the Claude API every time, with no minimum gap

- **Where:** `TokenomicsApp.swift:355-362` → `.tokenomicsBridgeRefreshRequested` → `UsageViewModel.refresh()` (`:557-581`) → `fetchAllProviders()`. `UsageService` only merges requests that run at the same moment; there's no minimum interval. The popover button ignores taps while `isLoading`, but these other paths have no such guard.
- **Scenario:** a user taps the widget's ↻ arrow a few times in a row because the spin is satisfying or the numbers look stuck. Each tap sends a new `/api/oauth/usage` request. `ClaudeProvider.swift:13-17` itself calls 3 minutes the safe polling floor, and going under it risks a 429. Then the 5 m → 10 m → … → 1 h backoff kicks in, and Claude shows stale numbers for up to an hour. Any app or web page can also open `tokenomics://refresh`; browsers ask first.
- **How sure:** medium. I read the chain. Whether a handful of quick calls triggers a 429 depends on Anthropic's limiter.
- **Fix:** coalesce refresh requests. Skip a provider fetched less than its own `pollInterval` ago, or less than about 60 s for Claude, unless the user pressed the popover button.

## B7: medium. Tapping a widget does nothing visible; the popover never opens

- **Where:** `TokenomicsApp.swift:353-354`: `case "open": NSApp.activate(ignoringOtherApps: true)`. Medium/large widgets set `.widgetURL(tokenomics://open)` (`TokenomicsWidgetEntryView.swift:398, 441, 550, 603`). The small widget sets no URL, so a tap does the same default launch/activate.
- **What's wrong:** Tokenomics is an `LSUIElement` agent with no windows, so activating it shows nothing. An older version's comment said "popover opens automatically via MenuBarExtra" (commit 628f4b5); that isn't true for an `.accessory` app. `StatusItemPresenter.open()` exists now and is used for notification clicks and Spotlight, but not here.
- **Scenario:** the user clicks the body of a medium widget expecting details and nothing happens.
- **How sure:** high that the handler never opens the popover (read and git history). I didn't click a widget, which the audit rules forbid.
- **Fix:** call `StatusItemPresenter.open()` (after a short delay, as `ShowUsageIntent` does) in the `"open"` case, and give the small widget the same `widgetURL`.

## B8: low. Closing a Sparkle dialog takes the Dock icon away from an open onboarding or uninstall window

- **Where:** `Tokenomics/Services/UpdaterService.swift:154-157` sets `.accessory` with no condition. `AccessoryPolicy.restoreIfNoWindowsRemain()` (`TokenomicsApp.swift:183-193`) exists to prevent exactly this.
- **Scenario:** the onboarding window is open (the app is `.regular`). The user opens the popover → Settings → Check for Updates and dismisses Sparkle's "up to date" or "update available" dialog. For user-started checks, Sparkle calls `dismissUpdateInstallation`, and with it `standardUserDriverWillFinishUpdateSession`, every time (`SPUUserInitiatedUpdateDriver.m:146`, `SPUUIBasedUpdateDriver.m:456`). The app drops to `.accessory` while onboarding is still open: its Dock icon and menu bar go away, it can't be Cmd-Tabbed to, and it's easy to lose behind other windows. A scheduled update alert shown during onboarding has the same effect.
- **How sure:** high on the code path (read, plus the Sparkle source in DerivedData). Not run.
- **Fix:** replace the line with `AccessoryPolicy.restoreIfNoWindowsRemain()`.

## B9: low. Hidden providers still send threshold alerts, "ready again" alerts and the reset celebration

- **Where:** `UsageViewModel.swift:1144-1150` evaluates every connected provider. `NotificationService.evaluate` (`:110-116`) and `trackExhaustion` (`:174-202`) never check `hiddenProviders`.
- **Scenario:** the user hides Codex CLI in AI Connections because they don't use it here. They still get "Codex CLI at 90%" banners and a confetti screen for a tool that appears nowhere in the app. Related: with Alert window set to "short" (the default), `trackExhaustion` still tracks the long window. The user can then get "Claude 7-Day Window is ready again" and confetti for a window they were never warned about.
- **How sure:** high (read). Hidden providers do still appear on the Notifications screen, so a user can work around it, but hiding doesn't imply muting.
- **Fix:** skip hidden providers in `fetchSingleProvider` before calling `evaluate`, and only track exhaustion for the windows the alert-window setting covers.

## B10: low. Hiding every provider turns the menu bar icon into a red error triangle

- **Where:** `UsageViewModel.swift:264-276`: with `visibleProviders` empty and any provider connected, `menuBarState` is `.error`. `AIConnectionsView` lets the user switch every provider off.
- **Scenario:** the user switches all providers off to pause tracking. The menu bar shows a red ⚠ and the popover says "Connect a Provider", even though nothing is wrong.
- **How sure:** high (read).
- **Fix:** if `visibleProviders` is empty only because providers are hidden, return `.unauthenticated` (empty rings), and/or block hiding the last visible provider.

## B11: low. The menu bar tooltip and VoiceOver label name every provider's windows "5hr" and "7day"

- **Where:** `UsageViewModel.swift:322`; the label is also used as the menu bar item's `accessibilityLabel` (`TokenomicsApp.swift:415`).
- **Scenario:** Copilot reads "GitHub Copilot: 5hr 40% | 7day 10%" (really Chat/Completions), and Gemini CLI reads "5hr" for "Tokens Today". VoiceOver users hear the wrong window names.
- **How sure:** high (read).
- **Fix:** use `usage.shortWindow.label` / `longWindow.label`.

## B12: low. The Launch at Login toggle silently undoes itself when macOS needs approval, and can show an old state

- **Where:** `PopoverView.swift:9` and `:921-930`.
- **What's wrong:** `@State launchAtLogin` is read once, so the long-lived popover can show a state that has since changed in System Settings. When `register()` leaves the status at `.requiresApproval`, for example after the user turned Tokenomics off under Login Items, `isEnabled` is false. That writes `false` back into the toggle, which fires `onChange` again and calls `unregister()`. The toggle snaps back off with no hint to approve it in System Settings.
- **How sure:** medium (read; the exact `register()` behaviour under `.requiresApproval` isn't verified).
- **Fix:** guard the write-back so it doesn't re-trigger, re-read the status in `settingsView.onAppear`, and when the status is `.requiresApproval` call `SMAppService.openSystemSettingsLoginItems()`.

## B13: low (risk). `StatusItemPresenter` would crash instead of doing nothing if AppKit drops the private key

- **Where:** `Tokenomics/Services/StatusItemPresenter.swift:59`: `$0.value(forKey: "statusItem")`.
- **What's wrong:** the comment promises "every step is guarded and failure is a silent no-op". But KVC on a missing key raises `NSUndefinedKeyException`, which Swift can't catch, so the app would crash. It works on today's macOS. If a future macOS renames the property, every notification click, onboarding completion and Spotlight "Show Usage" would crash the app.
- **How sure:** high about KVC's behaviour. Whether Apple will ever change this is a guess.
- **Fix:** check `responds(to: NSSelectorFromString("statusItem"))` before calling `value(forKey:)`, or read it through `perform`.

## B14: low (guess on the VoiceOver details). Popover tabs can't be reached by keyboard and VoiceOver can't select them

- **Where:** `BrandTabView.swift:163-207` and `ProviderTabView.swift:74-103`. The tabs are plain views with `.simultaneousGesture(TapGesture())`: no `Button`, no `.isButton`/`.isSelected` traits, no accessibility action. In icon-only mode (4+ brands) the unselected tabs have only an image with no `accessibilityLabel`; `.help` doesn't supply one.
- **Scenario:** a VoiceOver or Full Keyboard Access user with 4+ tools can't move between tabs and hears unlabeled images.
- **How sure:** medium. Whether SwiftUI exposes a press action for a `simultaneousGesture` tap wasn't tested.
- **Fix:** build each tab as a `Button(action:)` with `.buttonStyle(.plain)`, add `.accessibilityLabel(brand.displayName)` and `.accessibilityAddTraits(isSelected ? .isSelected : [])`, and keep the Cmd-drag as a simultaneous gesture.

---

## Looked at and found sound

- **Ring order:** short window = inner ring and long window = outer ring in `MenuBarRingsRenderer` (radius 5.5 inner / 9 outer) and in the small widget (`innerDia` vs `outerDia`). A single-window provider gets the single ring. Rings are template images (alpha only), so they adapt to light, dark and tinted menu bars.
- `UsageState` thresholds (70 / 90 / 100) and the clamping of fractions above 1.
- `NotificationService` behaviour within one run: idle → alerted → limitHit, the 10-point re-arm gap, a threshold of 100 giving a single alert, and the permission-denied path (gives up quietly; the Notifications screen shows the denied banner).
- Deep-link parsing: wrong scheme or unknown host is ignored, and nothing force-unwraps an input URL. The onboarding and uninstall windows set `handlesExternalEvents(matching: [])`, so a link that launches the app doesn't open them.
- Widget snapshot decoding: every newer field is optional, so older snapshots decode; unknown keys are ignored. With no data, or a pinned provider missing, the widget shows `NoDataView`. The large and extra-large legacy/brand layouts cap rows with "+N in app".
- Every target's deployment target is 14.0, and the app and widget share the same App Group id (`group.com.robstout.tokenomics`, file-based, avoiding the CFPrefs sandbox split).
- `PendingUpdateStore`'s numeric version compare and stale-badge cleanup.
- Pinned provider hidden → back to Smart mode; hiding the selected tab moves the selection (legacy path).
- `AccessoryPolicy` for onboarding and uninstall closing (Sparkle's own call is the exception, see B8).
- `SuccessPopModifier` and the other DesignSystem motion: these are finite loops, cancelled with their view.

## Not covered (for later rounds)

- I didn't run the unit tests. The test host shares the real `com.robstout.tokenomics` defaults domain, and `moveProvider`-style tests would overwrite the owner's saved provider order. Worth checking before anyone adds tests in that area.
- `tokenomics://share` / `showShareSheet` (`TokenomicsApp.swift:367-377`) picks `NSApp.windows.first(where: isVisible)`, which with the popover closed is probably the status-bar window, and it doesn't activate the app first. The picker may show in an odd place or not at all. Unverified guess; needs a hands-on check.
- `PopoverView` listens for `NSWindow.didBecomeKey/didResignKey` from **every** window (onboarding, uninstall, Sparkle). Each time one of those windows gets focus, `redetectProviders()` and `selectContextualTab()` run, and `resetNavigation()` runs whenever one loses it. I found no visible effect, but it does extra provider checks while onboarding is open.
- Medium widget in brand mode: the 3-row cap doesn't count brand header rows, so a multi-pool brand plus another brand may overflow the medium height. Layout not rendered.
- `WebCompanionService.swift:173` also calls `reloadAllTimelines()` (bridge area, adds to B5's budget question).
- `ActivityMonitor`, `PollingService` idle timing, the extension order/visibility sync (`applyExtension*`), and the "ready again" `threshold / 2` heuristic for rolling windows. These are the provider/polling and bridge auditors' areas.
- Menu-bar label `onAppear` reopens onboarding whenever it fires while onboarding isn't finished. Whether the label re-appears (display or Space changes) and re-opens a window the user closed wasn't tested.
- VoiceOver pass over Settings rows: the icon-only refresh and gear buttons in `SyncFooterView` have no explicit labels, and there are hidden zero-size ⌘R/⌘Q buttons in `PopoverView.swift:94-101`.
