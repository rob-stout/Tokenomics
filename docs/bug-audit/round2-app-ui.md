# Bug audit, round 2, area B: app UI and system integration

Branch `fix/bug-audit`, read-only, 2026-12-04. No source file changed, no test added, the
installed app was not launched. Throwaway scripts live in the session scratchpad under
`audit-r2-b/` (`spin.swift`, `move.swift`, `kvc.swift`).

Method: for each round-1 finding I read the cited code and its callers, looked for guards
elsewhere, checked comments, tests and git history for intent, and reproduced in a script
where the failing logic could be lifted out.

Tally: **12 confirmed** (B1–B8, B10, B11, B13, plus B9 in a narrower form), **0 fully refuted** (B9's main claim is refuted, and so is round 1's medium-widget header concern), **2 need a live check** (B12, B14; B5's reload-budget half also needs one).
New findings: **0 high, 2 medium, 5 low.**

---

## Verdict table

| ID | Verdict | Final severity | Reason |
|----|---------|----------------|--------|
| B1 | CONFIRMED | **high** | Reproduced again on the main actor: once the task is cancelled, `try? await Task.sleep` returns at once and the loop spins (315k iterations in 2.3 s, about 1 core). Closing the popover within about 1 s of the celebration appearing is enough to trigger it. |
| B2 | CONFIRMED | low | Reproduced. Every user has unconnected providers in `orderedProviders`, so Cmd-drag is wrong for anyone with Group by Company off. But that setting is opt-out (default on) and the gesture is hidden. |
| B3 | CONFIRMED | low | Nothing re-validates `selectedBrand` when `enabledBrands` shrinks. Narrow trigger, and it fixes itself on the next popover open. |
| B4 | CONFIRMED | medium | `alertStates` lives in memory only, with no seeding on launch. Every relaunch while usage is above the threshold fires the alert again. |
| B5 | CONFIRMED (timestamp) / NEEDS-LIVE-CHECK (budget) | medium | `updatedAt: Date()` on every write, and every poll writes. A second unconditional reload source also exists (`WebCompanionService`). The popover partly flags 429 staleness; the widget never does. |
| B6 | CONFIRMED | low | No minimum gap on widget ↻, `tokenomics://refresh`, the Refresh intent, ⌘R or the Group by Company toggle. Whether that leads to a 429 depends on Anthropic's limiter. |
| B7 | CONFIRMED | medium | `"open"` has only ever called `NSApp.activate`, even before 8d2e52f. Tapping any medium or large widget does nothing visible. |
| B8 | CONFIRMED | low | Sparkle source: `dismissUpdateInstallation` → `standardUserDriverWillFinishUpdateSession` on every user-started check, including "up to date". The app then drops to `.accessory` while onboarding or uninstall is open. |
| B9 | CONFIRMED, narrowed | low | Alerts for hidden providers are **by design**: Notifications lists hidden providers with their own on/off switch. The real defect is narrower: the reset celebration ignores the per-provider alert switch. |
| B10 | CONFIRMED | low | All hidden + any connected → `.error`, so the menu bar shows a red triangle and the popover shows "Connect a Provider". |
| B11 | CONFIRMED | low | The tooltip and VoiceOver label hard-code "5hr"/"7day". |
| B12 | NEEDS-LIVE-CHECK | low | The write-back loop is real (`onChange` sets `launchAtLogin` again, which re-fires it). Whether `register()` leaves `.requiresApproval` and whether the follow-up `unregister()` removes the Login Items entry can only be seen live. |
| B13 | CONFIRMED (latent) | low | `value(forKey:)` on a missing key crashes the process (`NSUnknownKeyException`, reproduced). Today the key exists; on this macOS even plain `NSWindow` answers `statusItem`. |
| B14 | NEEDS-LIVE-CHECK | low | The code has no `Button`, traits or labels, but SwiftUI may still expose the tap gesture as an action. One VoiceOver pass settles it. |
| (r1 not-covered) medium widget brand mode overflow from header rows | REFUTED | — | `BrandGroupRow.multiPoolLayout` no longer draws a brand header row. Multi-pool brands are flat rows, so the 3-row cap counts every drawn row. |

---

## Details per round-1 finding

### B1: confirmed, high

- **Evidence.** `ConfettiView.swift:30-36`. Only `ConfettiSimulation.advance`, driven by the `TimelineView`, sets `isFinished`, and its own 20 s cut-off (`t > 20`) also lives inside `advance`. So no exit exists once the view is gone. The popover's comment ("Each popover open re-runs onAppear") means its content disappears when it closes, so `.task` is cancelled on close. Script `audit-r2-b/spin.swift`: `@MainActor` loop, task cancelled at 0.3 s, 315,180 iterations by 2.3 s, `user+sys` ≈ 2.3 s over 2.5 s wall. Other main-actor work kept running, so the UI stays usable and the problem stays invisible.
- **Triggers, most common first:**
  1. A celebration shows when the popover opens and the user closes the popover within about 1 s, before the pieces land. This is a natural "oh nice, close" gesture.
  2. Tapping **Let's go** early.
  3. Closing the onboarding window during its confetti (shared component).

  The untouched 4 s auto-dismiss path is safe: with a 280 pt height and 1100 pt/s² gravity, every piece lands in about 1 s.
- **Fix.** `while !simulation.isFinished { do { try await Task.sleep(for: .milliseconds(250)) } catch { return } }`. A cancelled task then exits. No other change is needed.
- **Test.** Move the wait into a `static func waitUntilFinished(_ sim:)` and test that a task running it, cancelled while `isFinished == false`, completes within 100 ms (`await task.value` under a timeout).

### B2: confirmed, low

- **Evidence.** `ProviderTabView` gets `viewModel.visibleProviders` and passes back a *visible* index. `moveProvider` uses it as an index into `orderedProviders`, which holds **all** provider ids, including every not-connected one. Script `audit-r2-b/move.swift`, visible `[claude, codex, gemini, copilot]`:
  - Drag Claude onto slot 2 gives `[codex, claude, gemini, copilot]`.
  - Drag Claude onto slot 3 gives the same result: the first move lands at full index 3, which is visible slot 1, and later `onChanged` calls hit `fromIndex == toIndex`.
  - Drag Copilot onto slot 0 happens to work.
- **Why low.** It only affects people who turned Group by Company off. That toggle is in Settings → Preferences, default on (`FeatureFlags.brandAggregation`, on since 2.10.4). Cmd-drag is undiscoverable.
- **Fix.** Add a `static func reorderedProviderOrder(moving:toVisibleIndex:visible:order:)` mirroring the brand helper. Remove the provider, then insert it before the full-order position of `visible[toIndex]` when moving left, or after it when moving right. Call it from `moveProvider`.
- **Test.** Add `ProviderReorderTests` next to `BrandReorderTests`. With hidden ids interleaved, assert that the visible projection after moving to each slot 0…n-1 equals the plain array move.

### B3: confirmed, low

- **Evidence.** `selectedBrand` changes only on `didBecomeKey`, on a tap, and in the seed `onAppear` (which runs only when it's nil). Going Settings → Providers → back keeps the popover key, so nothing re-validates it. `brandBody(for:)` with no pools → `LoginView`. `BrandTabView` highlights nothing because the selection isn't in `brands`. If only one brand remains, the tab bar is gone too and the whole body reads "Connect a Provider".
- **Downgrade reason.** It needs the user to hide every pool of the brand that's currently open, in the same popover session, and reopening fixes it.
- **Fix.** In `brandMainContent`, compute `let activeBrand = selectedBrand.flatMap { brands.contains($0) ? $0 : nil } ?? brands.first`. Also add `.onChange(of: viewModel.enabledBrands) { if let s = selectedBrand, !$1.contains(s) { selectedBrand = $1.first } }` so the tab highlight follows.
- **Test.** Make the resolution a `static func activeBrand(selected:enabled:)` and unit-test the "selected no longer enabled" case.

### B4: confirmed, medium

- **Evidence.** `NotificationService.alertStates` is a plain `[String: AlertState]`. `evaluate` is called from `fetchSingleProvider` after every successful fetch, including the first one after launch, and the `.idle` case fires whenever `utilization >= threshold`. Nothing seeds the states from cached usage at startup. The sibling `exhaustedWindows` is persisted precisely "so a reset that lands after a relaunch still gets celebrated", which shows the author knew about the relaunch case for one half and not the other. No test or doc says the re-fire is intended.
- **Who sees it.** Anyone above their threshold on a long window (7-day, monthly) who restarts the app: Sparkle installs, login with Launch at Login, quitting and reopening. Each restart repeats the banner. At ≥100% it repeats "You've hit your usage limit" too.
- **Fix.** Persist `alertStates` as `[key: state]` in UserDefaults (`alertStates` key), alongside `exhaustedWindows`. To avoid carrying a stale `.alerted` across a reset while the app was quit, store the window's `resetsAt` with it and drop the entry when the new snapshot's `resetsAt` is later.
- **Test.** Extend `NotificationServiceTests` (it already uses `PreservedDefaults`, so add the new key to `notificationKeys`). Evaluate 85% with threshold 80, create a **new** `NotificationService` with the same mock center, evaluate 85% again, and assert one request total. A second case: the new snapshot has a later `resetsAt` and 85% → alert fires again.

### B5: timestamp confirmed, medium; reload budget needs a live check

- **Evidence, timestamp.**
  - `fetchProvider` always calls `pushToWidgets()`, even for providers that aren't connected: `fetchSingleProvider` returns early for those, but the push still runs.
  - `WidgetDataStore.write` stamps `updatedAt: Date()`.
  - The medium and large headers show `Text(snapshot.updatedAt, style: .relative)`.
  - A failed fetch keeps the provider's old `lastSynced` (`UsageViewModel.swift:1181, 1219`), but `UsageViewModel.lastSynced` takes the max across all providers.

  The popover footer does show a "rate limited" hint (`isShowingStaleData`), but only for a 429 on `selectedTab`. It doesn't cover offline failures, and in brand mode `selectedTab` may not be the brand being looked at. The widget has no stale hint at all.
- **More evidence for the reload rate (new).** `WebCompanionService.handleStateChange` calls `scheduleWidgetReload()` (5 s debounce) → `reloadAllTimelines()` on every `ext-side.json` change. The extension heartbeat rewrites that file about every 60 s. This undoes the "only reload if changed" care in `refreshBridgeProviders`. `WidgetReloadGate.reload()` reloads at once unless a ↻ hold is active, so one poll tick with N due providers gives N reloads.
- **Budget: needs a live check.** The widget already asks for a timeline every 2 minutes (`policy: .after(+2 min)`), so it doesn't depend on app-pushed reloads. Whether the extra reloads starve it can only be seen live. Single observation: leave a widget up for a working day with `log stream --predicate 'subsystem == "com.apple.chrono"'` and look for budget-exhausted or throttled messages for `com.robstout.tokenomics.widgets`.
- **Refined fix.**
  1. In `pushToWidgets`, build the entries and compare them with the last-written entries ignoring `updatedAt`; skip the write and reload when they're equal.
  2. Add `lastSynced` per `ProviderEntry`, and have the header show the **oldest** visible entry's time, not the write time.
  3. Have `WebCompanionService` skip its own reload, because `refreshBridgeProviders` already pushes when web pools change.
  4. For the popover, base the footer time on the providers shown in the current tab.
- **Test.** `WidgetDataStoreTests`: write the same entries twice to a temp `fileURL` and assert the second call reports "unchanged". Split `write` into `makeSnapshot` + `writeIfChanged`, returning a Bool.

### B6: confirmed, low

- **Evidence.** These paths reach `refresh()` → `fetchAllProviders()` with no time check:
  - `tokenomics://refresh` (widget ↻, and any app or web page)
  - `RefreshUsageIntent`
  - The hidden ⌘R button (`PopoverView.swift:96`): no `isLoading` guard, unlike the footer button at `SyncFooterView.swift:51`
  - **The Group by Company toggle**, which calls `viewModel.refresh()` only to redraw (`PopoverView.swift:915`)

  `UsageService` single-flights requests that overlap, but nothing stops back-to-back ones. `WebCompanionService.onRefreshRequested` is never invoked, so the extension isn't a trigger (round 1 didn't claim it was).
- **Why low.** It takes deliberate repeated taps, and the 429 effect is unproven.
- **Fix.** Inside `refresh()`, skip providers whose `lastSynced` is newer than `min(pollInterval, 60 s)`, unless `force: true`, which only the footer button passes. Make the Group by Company toggle call `pushToWidgets()` plus a redraw, not `refresh()`.
- **Test.** Inject a fake provider counting `fetchUsage` calls. Two `refresh()` calls 1 s apart should give 1 fetch, and `refresh(force: true)` should give 2.

### B7: confirmed, medium

- **Evidence.** `AppDelegate.handleGetURL` `"open"` → `NSApp.activate`. The `.accessory` app has no window to bring forward. The version before 8d2e52f did the same: MenuBarExtraAccess was bound but never set on open. The medium and large widget views set `.widgetURL(tokenomics://open)` on the whole body. The small widget has no URL, so a tap uses the default launch.
- **Fix.** `case "open": NSApp.activate(ignoringOtherApps: true); DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { StatusItemPresenter.open() }`. This is the same delay `ShowUsageIntent` uses. Also add `.widgetURL(URL(string: "tokenomics://open"))` to `SmallWidgetView`.
- **Test.** URL routing isn't unit-testable as written. Move the host switch into a `DeepLinkRoute(url:)` enum and test that `tokenomics://open` → `.openPopover`, while unknown hosts and other schemes → nil. The popover opening itself is a manual check.

### B8: confirmed, low

- **Evidence.**
  - `SPUUserInitiatedUpdateDriver.abortUpdateWithError:` → `_abortUpdateWithError:showErrorToUser:YES` → (for `SUNoUpdateError`, after the "up to date" alert is acknowledged) `dismissUpdateInstallation` → `standardUserDriverWillFinishUpdateSession` → `setActivationPolicy(.accessory)`.
  - Scheduled checks call it only if an update was shown (`showErrorToUser:_showedUpdate`).
  - `AccessoryPolicy.restoreIfNoWindowsRemain()` exists, and `AccessoryPolicyTests` covers it.
- **Fix.** `func standardUserDriverWillFinishUpdateSession() { AccessoryPolicy.restoreIfNoWindowsRemain() }`.
- **Test.** `AccessoryPolicyTests` already covers the window predicate. A unit test that the updater delegate calls the policy needs a seam, so a manual check is enough: with onboarding open, choose Check for Updates, dismiss the dialog, and the Dock icon should stay.

### B9: confirmed in a narrower form, low

- **What round 1 got wrong.** Alerts for hidden providers are intended. `NotificationsView` lists `connectedProviders`, hidden ones included, each with its own on/off switch. Hiding a tab and muting alerts are separate controls. Celebrating a long-window reset when the alert window is "short" is also reasonable: the user was blocked by that window.
- **What is a defect.** In `trackExhaustion`, the pending **celebration** is written whether or not `config.isEnabled`; only the banner checks it (`if config.isEnabled { fireResetNotification }`). A user who turned Claude alerts off still gets the full-popover confetti screen ("Claude 5-Hour Window is ready again") the next time they open the popover after a reset. Hidden providers also get the celebration, which names a tool that appears nowhere in the UI.
- **Fix.** Only write `pendingCelebrationKey` when `config.isEnabled` and the provider isn't hidden. Pass `isHidden` into `evaluate`, or filter in `consumePendingCelebration` against `SettingsService.hiddenProviders`.
- **Test.** `NotificationServiceTests`: with the config disabled, run 85% then 10%, and assert `consumePendingCelebration()` returns nil.

### B10: confirmed, low

- **Evidence.** `menuBarState` → `.error` when `visibleProviders` is empty and any provider has auth. `AIConnectionsView` puts a switch on every connected row with no last-one guard. The popover falls to `LoginView` through `brands.first == nil`.
- **Fix.** Return `.unauthenticated` (empty rings) when every connected provider is hidden, and show a "All providers hidden. Show one in Settings → Providers." line in place of `LoginView`.
- **Test.** Make the decision a `static func menuBarState(visible:connections:hidden:)` and assert all-hidden → `.unauthenticated`.

### B11: confirmed, low

- **Fix.** Use `"\(id.displayName): \(usage.shortWindow.label) \(…)% | \(longWindow.label) \(…)%"`.
- **Test.** Make `menuBarTooltip` a static over `[(ProviderId, ProviderUsageSnapshot)]`, then assert that Copilot's line contains its own window labels and no "5hr".

### B12: needs a live check, low

- **What the code shows.** The toggle's `onChange` calls `setEnabled(newValue)` and then sets `launchAtLogin = isEnabled`. If `register()` doesn't reach `.enabled`, that write changes the value and re-fires `onChange(false)` → `unregister()`. `@State launchAtLogin` is read once at popover construction and never refreshed.
- **Single observation that settles it.** In System Settings → General → Login Items, switch Tokenomics off. Then turn the toggle on in the popover and check two things: does the switch snap back, and does the Tokenomics row disappear from Login Items, which would mean the `unregister()` removed it.
- **Fix if confirmed.** Use a `@State var isSyncingLaunchAtLogin` guard around the write-back. Re-read in `settingsView.onAppear`. On `.requiresApproval`, call `SMAppService.openSystemSettingsLoginItems()`.

### B13: confirmed as a latent risk, low

- **Evidence.** `audit-r2-b/kvc.swift`: `NSWindow.value(forKey: "statusItemRenamedInFutureOS")` aborts with `NSUnknownKeyException`. On this macOS, plain `NSWindow` also responds to `statusItem`, so a `responds(to:)` check passes here, but it still protects against a future rename.
- **Fix.** Use `.filter { $0.responds(to: NSSelectorFromString("statusItem")) }` before `value(forKey:)`. That makes the comment's "silent no-op" true.
- **Test.** None useful (private API). Keep it as a code review item.

### B14: needs a live check, low

- **Single observation.** With VoiceOver on and 4+ brands, VO-arrow through the tab bar. Listen for whether unselected tabs are announced by name and whether VO-Space switches the tab. Separately, with Full Keyboard Access on, check whether Tab focus ever lands on a tab.

---

## Test host: do unit tests touch the owner's real settings?

**Yes. Several existing tests change or erase real settings, and the test host also runs the full live app.**

- **How the tests are hosted.** `TokenomicsTests` is a `bundle.unit-test` that depends on `Tokenomics`. The generated project sets `TEST_HOST = $(BUILT_PRODUCTS_DIR)/Tokenomics.app/Contents/MacOS/Tokenomics` and `BUNDLE_LOADER = $(TEST_HOST)` (`project.pbxproj:2165, 2209, 2249, 2346`). The app's bundle id is `com.robstout.tokenomics` in **both** Debug and Release (`project.yml`: one `PRODUCT_BUNDLE_IDENTIFIER`, with no per-config override). So `UserDefaults.standard` in the tests is the same defaults domain (via cfprefsd) that the owner's installed app reads.
- **What already guards this.** The authors knew. `PreservedDefaults` (saves, clears and restores keys under a file lock) is used by `SettingsServiceTests`, `NotificationServiceTests` and `DocSnapshotTests`. `FeatureFlagsTests` saves and restores by hand. `AppDelegate` skips the NMH install and bridge services, and points `MacSideStateExporter` at a temp dir, under `XCTestConfigurationFilePath`.
- **Tests that change real settings without restoring them:**

  | Test | What it does to the owner's settings |
  |------|------|
  | `PopoverBrandAggregationTests.testDuring_pinTrackerDowngradeSafety_oldCodexPinRemainsValid` | `SettingsService.pinnedProviders = [.codex]`, never restored. After a test run, the next app launch pins the menu bar to Codex CLI. |
  | `PopoverBrandAggregationTests` setUp/tearDown | `removeObject(forKey: "providerVisibility")`: erases the visibility map and its sync timestamps. On next launch `seedVisibilityStampsIfNeeded` re-stamps "now", so the Mac's on/off wins over any newer extension change. |
  | `MacBridgeIntegrationTests` tearDown | Same erase of `providerVisibility`. Its tests also write `.cursor`, `.codex`, `.gemini` and `.copilot` visibility first. |
  | `SettingsServiceTextSizeTests` (in `TextSizeTests.swift`) | tearDown `removeObject(forKey: "textSize")`: resets the owner's Text Size to Compact. |

- **Round-1's specific claim.** "Tests that reorder providers would overwrite his saved order" is **not true today**. The only test writing `providerOrder` is `SettingsServiceTests`, which preserves it. `BrandReorderTests` calls the pure static `reorderedProviderOrder`, and no test calls `moveProvider`/`moveBrand` on a live view model. A new test that did would clobber the order, so the warning still holds for future tests.
- **Bigger, and needs a live check: the host runs the whole app.** No code in `TokenomicsApp`, `MenuBarLabel` or `UsageViewModel` checks `XCTestConfigurationFilePath`. When the host launches, `UpdaterService()` starts Sparkle and removes `SUAutomaticallyUpdate` from the real domain. `MenuBarLabel.onAppear` → `startPolling()` reads the real `hasCompletedOnboarding == true`, so the test host then polls with the owner's real credentials:
  - Claude API calls, which add to the 429 budget B6 worries about
  - Keychain reads
  - `SettingsService.cacheUsage` into real keys
  - `WidgetDataStore.write` to the real App Group file
  - `NotificationService` writes to real `exhaustedWindows`/`pendingResetCelebrations`, and its fresh `alertStates` means threshold banners can fire from the test host (B4's root cause)

  `parallelizable: true` can start several hosts. **Single observation:** run the unit tests once and watch `log stream --predicate 'subsystem == "com.robstout.tokenomics" AND category == "PollingService"'` for "Polling starting" from the test-host PID.
- **Fix.** Return early from `MenuBarLabel.onAppear` and `UpdaterService.init` under XCTest, as `AppDelegate` already does. Then wrap every test that writes settings in `PreservedDefaults`: add `pinnedProviders`, `providerVisibility` and `textSize` to the three classes above. A Debug-only bundle-id suffix would isolate the domain completely, but it also changes the App Group and keychain identity of debug builds, so it's a bigger decision.

---

## New findings

### B2-1: medium (developer-only). Running the unit tests changes the owner's real pin, Text Size and visibility sync

- **Where:** `TokenomicsTests/PopoverBrandAggregationTests.swift:211` and `:43`, `MacBridgeIntegrationTests.swift:20-24`, `TextSizeTests.swift:110-115`. Details in the test-host section.
- **Scenario:** Rob runs ⌘U. The next time Tokenomics launches, the menu bar is pinned to Codex CLI instead of Smart, the popover is back to Compact text, and the extension's recent on/off choices lose to the Mac's re-stamped ones.
- **How sure:** high (read). Not run, because running the tests would cause it.
- **Fix:** wrap those three classes in `PreservedDefaults(keys: ["pinnedProviders", "providerVisibility", "textSize", …])` like `SettingsServiceTests`, and guard live polling and Sparkle under XCTest.
- **Test:** a meta-test isn't practical. The check is a grep in review: any test touching `SettingsService.*` or `UserDefaults.standard` must create `PreservedDefaults`.

### B2-2: medium. Every widget size offers a Provider picker, but only the small widget uses it

- **Where:** `TokenomicsWidgets.swift:65-71`: one `AppIntentConfiguration` with `SelectProviderIntent` for all families. `entry.selectedProvider` is read only in `SmallWidgetView` (`TokenomicsWidgetEntryView.swift:164`). The intent's own doc says "for the small widget".
- **Scenario:** the user right-clicks a medium or large widget → Edit "AI Usage" → Provider → Claude, expecting a Claude-only widget. Nothing changes; it still lists every provider. That looks like a broken setting.
- **How sure:** high (read).
- **Fix:** split into two widget kinds: small with `AppIntentConfiguration`, medium and large with `StaticConfiguration`. That breaks existing placed medium and large widgets, which would need re-adding, so a cheaper option is to filter `snapshot.providers` to the selection in medium and large when it isn't `.smart`. Either way, the picker should not be a no-op.
- **Test:** `WidgetBrandLayoutTests`-style: given a snapshot of 3 providers and selection `.claude`, the medium view's provider list (factored into a static) is `[claude]`.

### B2-3: low. When no visible provider is left (all hidden, or the only tool signed out), widgets freeze on the old numbers forever

- **Where:** `UsageViewModel.pushToWidgets` (`:1106-1116`): `guard !entries.isEmpty || needsReauth else { return }`. `needsReauth` only counts `.needsKeychainAccess`/`.authExpired` on **visible** providers.
- **Scenario A:** the user hides every provider to pause tracking (B10). The widgets keep showing the hidden providers' last numbers, and the header time keeps ageing.
- **Scenario B:** a Claude-only user removes Claude Code's credentials (logout or reinstall). On next launch `ClaudeProvider.checkConnection` returns `.installedNoAuth` (`ClaudeProvider.swift:154`), which isn't visible and isn't "needs reauth". No write ever happens, and the widget shows the last Claude percentages indefinitely. The small widget has no timestamp at all.
- **How sure:** high (read). The guard exists to stop startup noise from blanking widgets. It needs to tell "no data yet" apart from "nothing to show".
- **Fix:** write an empty snapshot once detection has finished (`pollingStarted` and the first `detectProviders` done) and `visibleProviders` is empty. `NoDataView` then shows "Open Tokenomics to sync".
- **Test:** factor the guard into `static func shouldWriteWidgets(entries:needsReauth:detectionDone:)` and assert that the all-hidden case after detection → write.

### B2-4: low. When its data is stale, the small widget shows the old percentage with "Resets in Now", with no sign that the number is out of date

- **Where:** `SmallWidgetView` (`TokenomicsWidgetEntryView.swift:285-290`) plus `shortTimeUntilReset` (`WidgetDataStore.swift:133-160`): it returns "Now" once `resetsAt` has passed, and "Today"/"Tomorrow"/weekday for ≥24 h. The small widget never shows `updatedAt`.
- **Scenario:** the app is quit, or Claude sits in a 429 backoff past the 5-hour reset. The small widget keeps saying "95%" and "Resets in Now". The window has in fact reset, so the user thinks they're blocked when they aren't. Monthly short windows read "Resets in Tomorrow" / "Resets in Mon".
- **How sure:** high (read).
- **Fix:** in the widget, treat a window whose `resetsAt < entry.date` as reset: show the ring at 0% with "Reset". This mirrors what the next poll would show. Change the ≥24 h strings to work after "Resets " ("Resets tomorrow", "Resets Mon") instead of being prefixed with "in".
- **Test:** `WidgetWindowEntryTests`: an entry with `resetsAt` in the past → the display utilization is 0 and the label is "Reset". `shortTimeUntilReset` for +30 h → no "in Tomorrow" phrasing.

### B2-5: low (may be intended). Smart mode ranks only the short window, so a provider blocked by its weekly or monthly limit drops out of the menu bar

- **Where:** `UsageViewModel.worstOfNUsage()` (`:291-295`) and `menuBarState` (`:285`), both using `shortWindow.utilization`. The small widget's Smart pick does the same (`TokenomicsWidgetEntryView.swift:166`).
- **Scenario:** Claude's 7-day window is at 100%, so the user can't use Claude, while its 5-hour window is at 3% and Codex's 5-hour is at 40%. The menu bar shows Codex at 40%. Nothing on the menu bar says the user is locked out of Claude for days.
- **How sure:** high on the behaviour. Whether it's intended I can't tell: nothing in docs or comments says "short window only by design". The ring-order rule doesn't cover selection.
- **Fix, if not intended:** rank by `max(short, long ?? 0)`, or by "any window ≥ 100% first, then short". The menu-bar text stays the short window's %.
- **Test:** `worstOfN` as a static over snapshots: Claude (3%, 100%) vs Codex (40%, 10%) → Claude.

### B2-6: low (needs a live check). The widget's "Share" link may show the share picker in the wrong place, or not at all

- **Where:** `AppDelegate.showShareSheet` (`TokenomicsApp.swift:367-377`).
- **What the code does:** it anchors `NSSharingServicePicker` to `NSApp.windows.first(where: \.isVisible)` without activating the app.
  - **Popover closed:** the candidates are the status-bar window(s). On a multi-display Mac the first one may be a replica on another screen.
  - **Onboarding or uninstall open:** it anchors to that window.
  - **Cold launch** from the link (app not running): the Apple Event can arrive before the status item exists, so nothing visible matches and the tap silently does nothing.
- **Single observation:** quit Tokenomics, tap the medium widget's share link, and see whether a picker appears. Then repeat with the app running and the popover closed.
- **Fix:** `NSApp.activate`, then anchor to `StatusItemPresenter`'s status item button (`button.bounds`, edge `.minY`), deferred until the status item exists.

### B2-7: low. Any window gaining focus consumes the "open on this provider" request from a notification click

- **Where:** `PopoverView.swift:104` listens for `didBecomeKeyNotification` from **every** window and calls `selectContextualTab()`. That call clears `NotificationTabRequest.pending` (`UsageViewModel.swift:779-780`).
- **Scenario:** the user clicks a "Codex CLI at 90%" banner while the onboarding or uninstall window is open, or while a Sparkle dialog is up. The `StatusItemPresenter.open()` delay is enough for the other window to become key first, which clears the request. The popover then opens on the Smart tab instead of Codex. Rare, and the observers also do pointless provider re-detection whenever onboarding gets focus.
- **How sure:** medium (read; the order of key events wasn't observed).
- **Fix:** filter the notifications to the popover's own window: capture it with a small `NSViewRepresentable`, or check `note.object as? NSWindow` against a class-name test for the MenuBarExtra panel.
- **Test:** manual.

---

## Looked at in round 2 and found sound

- **Ring order:** inner = short and outer = long in the menu bar and the small widget. A single-window provider gets one ring (outer size on the widget, the single-ring renderer in the menu bar). Menu-bar images are `isTemplate = true` with alpha-only drawing, so they follow light, dark and tinted bars. The red error triangle's `Color.red` is flattened to the template look in the menu bar; harmless. Only one provider is ever drawn in the menu bar, so "many providers" has no layout effect there.
- **Large widget at 7 providers (legacy):** 7 compact rows plus the share CTA fit the large height (estimated ≈ 304 pt of 317 pt). Brand mode caps at 6 data rows plus "+N in app". Extra-large portrait uses 14.
- **0 providers:** every size falls to `NoDataView` (but see B2-3 for when the file never gets emptied).
- **Medium brand mode:** no header rows any more (see the REFUTED row), and the 3-row cap is real.
- **Notification threshold controls:** the stepper (50–100 in steps of 10) and the on/off switch persist immediately through `SettingsService.setNotificationConfig`, and `evaluate` re-reads the config on every fetch, so changes apply on the next poll. The alert-window picker persists the same way.
- **Per-provider poll intervals** are fixed in code (`pollInterval` per provider). There's no user control to audit, despite the CLAUDE.md feature line.
- **Provider visibility switches** persist through `toggleVisibility` → `SettingsService.setVisibility` and the exporter, and `setHidden` moves `selectedTab` and drops a hidden pin.
- **About screen:** it's an in-popover view, not a window. All five link targets resolve (`robrstout.com`, `trytokenomics.com/help/browsers` and the GitHub URLs returned 200; `docs/PRIVACY.md` and `LICENSE` exist on `main`).
- **Check for Updates** activates the app before Sparkle, and the gentle-reminder path posts a notification instead of a hidden alert.

## Still not covered

- Live confirmation of B5's budget effect, B12, B14, B2-6, and the test-host polling claim. Each has a single observation listed above.
- Medium-widget height at exactly 3 compact rows plus "+N in app" (legacy and brand). By estimate it's within a few points of the 155 pt medium height. It needs a render at each Text Size, since the widget ignores app Text Size but not system font size.
- `MenuBarLabel.onAppear` re-firing (display or Space changes) and reopening onboarding for a user who closed it mid-setup: not reproducible without running the app.
- VoiceOver on Settings rows and the icon-only footer buttons (`SyncFooterView` refresh and gear have no `accessibilityLabel`).
- Popover width uses `visibleProviders.count`, not the brand count. In brand mode the popover can be wider than the tab bar needs. Cosmetic, not rated.
- `Group by Company` and the hidden beta "Brand aggregation" toggle are two `@State` copies of one flag. Flipping one leaves the other's switch stale until Settings reopens. Cosmetic.
