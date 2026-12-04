# Bug audit, round 3 (final pass): Mac side

Branch `fix/bug-audit`, read-only, 2026-12-04. No source file changed, nothing committed. The
Swift unit tests were **not** run, the installed app was not launched, and no provider API,
credential or Keychain item was touched. Scratch scripts are in the session scratchpad under
`audit-r3-mac/`:
- `codex_tail.py` replays `CodexProvider.parseLastSessionData` at every line end of the real
  Codex rollout files on this Mac. It prints counts only: event types, `limit_id`, and whether
  a window is present. It never prints content or tokens.
- `lock.py` runs `/usr/bin/sqlite3` against throwaway WAL and rollback-journal databases while
  another connection holds a write lock.

For Cursor, only the file names of `state.vscdb*` and the 4 header bytes that encode the
journal mode were read.

**Part 1 tally (13 round-2 findings challenged):** 11 confirmed, 0 refuted, 2 need a live
check. Several sub-claims are corrected below. A2-7 is a pointer to A6 and isn't judged
separately. B2-1 was skipped as asked; note that `AppEntryPoint` + `TestHostApp` in
`TokenomicsApp.swift:12-30` now keep the test host from running the real app.

**New findings:** 0 high, 2 medium, 4 low (M3-1 … M3-6).

---

## Part 1: second opinion on round 2's new findings

| ID | Verdict | Severity | Reason |
|---|---|---|---|
| A2-1 Codex flicker → false "ready again" + repeat alerts | **CONFIRMED**, plus a second trigger | medium | Traced end to end: `findLatestSessionData` falls back to an older file, `trackExhaustion` celebrates below threshold/2, and `evaluateWindow` re-arms below threshold-10. My replay of the real logs also found a **same-file** trigger that needs no fallback (M3-4). |
| A2-2 Gemini `.unavailable` has no UI | **CONFIRMED**, one sub-claim corrected | medium | `providerContent` (`PopoverView.swift:430-470`) has no `.unavailable` branch, `usageToKeep` keeps the usage, and `menuBarState` doesn't count it as needing action. Correction: the reason *is* shown in one place, the Settings → AI Connections row (`connection.statusText`). New detail: a nil plan is treated as `.free` (`GeminiProvider.swift:50`). So the plan picker shows, and choosing **Free** lands on the endless spinner. The AI Connections plan switcher shows only when `isConnected`, so it can't be changed back there. |
| A2-3 Errors invisible when old numbers exist; footer "Updated just now" | **CONFIRMED** | medium | `errorView` needs `usage == nil` (`PopoverView.swift:464`). `SyncFooterView` gets `viewModel.lastSynced`, the max over every provider (`UsageViewModel.swift:332-336`). Codex, Gemini and connected web pools stamp `Date()` every 60 s, so the footer is almost always "just now". |
| A2-4 Threshold alerts repeat after relaunch | **CONFIRMED** | low–medium | Same defect as **B4** (`alertStates` in memory only, `NotificationService.swift:85`). Merge the two into one fix. |
| A2-5 No sleep/wake or network handling | **CONFIRMED** (idle floor) / NEEDS-LIVE-CHECK (wake beats Wi-Fi) | low | No wake or `NWPathMonitor` observer exists (grep). `Task.sleep(for:)` uses the continuous clock, so the first tick fires right after wake. Every provider is due by then, `isIdle` is true, and the next retry is 15 min away. Whether that first tick fails because Wi-Fi isn't back needs a Console look. |
| A2-6 Claude per-model weekly caps never alert | **CONFIRMED** (behaviour) | low | `extraWindows` is read only by `PopoverView.swift:497`. Intent: commit `2aa71e0` says "drawn under the main bars like the browser extension does", so display-only was the plan. Alerting on it is a product call, not an oversight. |
| A2-8 Notification and fetch state machines untested; tests that can't fail | **CONFIRMED** | medium (regression risk) | `NotificationServiceTests.swift:61-211` really ends in "No crash = pass", and `:65`, `:89`, `:105`, `:133`, `:162`, `:176`, `:197`, `:228` build `NotificationService()` with the real center. The two other no-assert tests (`UsageServiceTests.swift:104`, `MacSideStateExporterTests.swift:199`) were checked as well. |
| B2-2 Widget Provider picker is a no-op on medium/large | **CONFIRMED** | **low** (was medium) | One `AppIntentConfiguration` for every family (`TokenomicsWidgets.swift:58-72`). `selectedProvider` is read only in `SmallWidgetView` (`TokenomicsWidgetEntryView.swift:164`). Nothing breaks; a setting just does nothing. |
| B2-3 Widgets freeze when nothing visible is left | **CONFIRMED** | low | `pushToWidgets` guard (`UsageViewModel.swift:1113-1114`). Both scenarios check out. On sign-out, `.notAuthenticated` re-derives Claude to `.installedNoAuth`, which isn't visible and isn't "needs reauth". No write ever happens. |
| B2-4 Small widget "Resets in Now" on stale data | **CONFIRMED** | low | `shortTimeUntilReset` returns "Now" once `resetsAt` has passed (`WidgetDataStore.swift:138-139`), and the small widget prefixes "Resets in". The ≥24 h strings read "Resets in Tomorrow" / "Resets in Mon". |
| B2-5 Smart mode ranks only the short window | **CONFIRMED** | low | Duplicate of **A15**; merge them. Intent: `docs/case-study-narrative.md:410` says Smart mode should "always show the most constrained provider", which a 100 % weekly window is. The same file (`:186`) describes the short-window max as the implementation. Code and stated goal disagree, so Rob should pick one. |
| B2-6 Widget Share link picker placement | **NEEDS-LIVE-CHECK** | low | `showShareSheet` anchors to `NSApp.windows.first(where: \.isVisible)` without activating the app (`TokenomicsApp.swift:367-377`). Where AppKit draws the picker from a status-bar window can only be seen live. |
| B2-7 Any window gaining key eats the notification's tab request | **NEEDS-LIVE-CHECK**, leaning refuted | low | Correction: the notification click path has **no delay**. It sets `pending` and calls `StatusItemPresenter.open()` in the same main-actor turn (`TokenomicsApp.swift:510-516`), and macOS activates the app (making onboarding key) *before* delivering `didReceive`. The race also needs `PopoverView`'s `.onReceive(didBecomeKey)` to be subscribed while the popover is **closed**. The comment "Each popover open re-runs onAppear" suggests the content is torn down. |

### Notes on the confirmed ones

- **A2-1.** The chain holds even when notifications are off. `trackExhaustion` runs before the
  `config.isEnabled` check (`NotificationService.swift:124`) and always writes the pending
  celebration (B9). So a flicker also queues the confetti screen for alerts-off users.
- **A2-2.** Pinned-mode corner case: if Gemini is pinned, `activeUsage` shows the frozen
  numbers in the menu bar with no hint.
- **A2-5.** `claimStaleProviders` uses the normal interval, and the wake tick just marked
  everything fetched. So opening the popover within 3 min of wake doesn't re-fetch Claude
  either. That part of round 2 holds.

---

## Part 2: the gaps rounds 1–2 left

### Bridge visibility sync, Mac side read together with `bridge.ts` and the options page

- **Can a first sync hide a native provider?** Only if the user toggled it off in the
  extension. The extension writes `providerVisibility` entries in exactly one place,
  `options/options-logic.ts:29-46` (a user toggle). `bridge.ts` only merges, and the popup only
  reads. The options page defaults a missing entry to *enabled* (`options.tsx:313`), the same
  as the Mac. So with no toggle there's nothing newer than a missing Mac stamp. The one
  surprise is the known product question from round 1: the extension's "Claude" toggle is the
  same id as Claude Code, so turning it off in the browser hides Claude Code on the Mac.
- **Can it un-hide a provider the user hid on the Mac?** No. Hides made before the sync existed
  are stamped "now" by `seedVisibilityStampsIfNeeded`, and that runs first in both
  `startBridgeServices` (`TokenomicsApp.swift:353`) and `applyExtensionVisibility`
  (`UsageViewModel.swift:640`). Every Mac toggle goes through `SettingsService.setVisibility`,
  which stamps "now". No other code path writes `hiddenProviders` (grep).
- **Precision.** `.iso8601` encodes whole seconds, while the extension stamps milliseconds. On
  this macOS an adopted ms stamp is stored truncated, so the next `ext-side.json` change adopts
  it once more and echoes it. That loop converges after one or two round trips. It's harmless
  and is a symptom of C1/C5, not a new bug.
- **Found while reading `bridge.ts`:** a toggle made during an in-flight send is overwritten.
  See **M3-3**. This is extension code, so cross-check it with `round3-extension.md`.

### `MacSideStateExporter` and `WebCompanionService` file watching

- **Watcher on an atomically replaced file: sound.** The FSEvents stream watches the
  *directories* with `kFSEventStreamCreateFlagFileEvents` and matches the path suffix
  `ext-side.json`. A tmp-then-rename write reports the rename at the destination path. Both
  directories are created up front (`BridgeFileIO.containerURL()` creates it; the group
  container path is fixed).
- **Double-firing.** Possible: `scheduleReload` "debounces" with a Task that never sleeps, so
  cancelling it rarely helps. The only effect is a redundant `refreshBridgeProviders`, and
  notifications can't double-fire because `evaluate` is synchronous on the main actor. Not a
  bug. Each event reloads widgets unconditionally, which is already B5.
- **Missed events.** A write that lands between the initial read in `init` and
  `startWatching` waits for the next heartbeat (≤ 60 s). Not worth a finding.
- **Main thread.** The callback runs on `.main` but only spawns a Task. The VM's observer then
  decodes `ext-side.json` twice on the main actor (`applyExtensionProviderOrder` and
  `applyExtensionVisibility`, each calling `readStateFromAppGroup()`). The files are a few KB,
  so this isn't user-visible.
- **Exporter writes: sound** (actor, 250 ms debounce, flock, tmp + rename, mirror). **But the
  view model only gets the exporter when the popover first opens.** See **M3-1**, the most
  important new item.

### Connector ↔ poll race

- **Mostly safe by design.** Connectors never write `providerStates`. The view model learns
  about a new connection only through `checkConnection` (poll, `redetectProviders`, or the
  popover opening after onboarding). `applyFetched` blocks the not-connected → not-connected
  overwrite, and `redetectProviders` writes only when its own result differs from the state
  it captured.
- **One narrow, real gap (low, not numbered).** `APIKeyConnector.submitAPIKey` saves the
  *candidate* key to the Keychain before verifying it (`APIKeyConnector.swift:158-160`).
  The chooser lets you re-open a connected API-key provider (connected rows are tappable,
  `ProviderChooserView.swift:121`). A Runway or Stability poll that happens to run during the
  ~1 s verification of a mistyped key reads the bad key, gets 401, and sets `.authExpired`
  with the bars cleared. The old key is then restored, and the next poll heals it within
  10 min. The odds are about 1 s in 600 s.
- **The real Mac-side state bug in this area is Disconnect, not connecting:** see **M3-2**.

### Cursor `sqlite3` while Cursor has `state.vscdb` open: settled, not a bug today

- The header bytes 18–19 of this Mac's `state.vscdb` are `02 02`, meaning **WAL mode**, with a
  `-wal`/`-shm` pair present.
- `lock.py` reproduced the behaviour with the system `/usr/bin/sqlite3`:
  - In WAL mode, a read succeeds while another connection holds `BEGIN IMMEDIATE` or
    `BEGIN EXCLUSIVE`.
  - Only in rollback-journal mode with an EXCLUSIVE lock does it fail at once (exit 1,
    "database is locked"). Then `readAccessToken` returns nil, `checkConnection` gives
    `.installedNoAuth` (A1 path), and `fetchUsage` gives `.notAuthenticated`, kept as an
    error under old numbers (A2-3).
- Risk only if Cursor ever switched journal modes. If you want belt and braces, add
  `-readonly` and `.timeout 2000` to the arguments.

### Widgets at the extremes

| Case | Result |
|---|---|
| **0 providers** | `NoDataView` in every size. The stale-file problem is B2-3 and **M3-6**. |
| **Medium, 3 compact rows plus "+N in app"** | Measured from the code: 14 top pad + ~13 header + 8 + 3 × 17 rows + 2 × 8 min spacers + 13 footer + 10 + 16 bottom ≈ **141 pt** against the 155 pt medium height. Brand mode with a two-pool brand uses a fixed 12 pt pool spacing, ≈ 145 pt. It fits, with about 10 pt slack. |
| **Large at 7** (legacy) | ≈ 277 pt against about 345 pt. It fits. Brand mode caps at 6 plus "+N". |
| **Long names** | Compact rows show no names. `LargeProviderRow` has a 48 pt label column at 9 pt, so "Premium Requests" or "Included Usage" wrap to two lines. That's a cosmetic row-height change and isn't rated. |
| **Stale data** | B2-4 (small) and B5 (medium/large header). |
| **Decoding older/newer files** | Every field added since 5.6 is optional and decoded with `decodeIfPresent` semantics, and unknown keys are ignored. Dates use the default `.deferredToDate` on both sides, and `.distantFuture` round-trips. App and widget ship in one bundle, so a mismatch only lasts the seconds of a Sparkle swap. Sound. I also checked that no provider can put NaN or ∞ into a snapshot (every division is guarded), since that would make `JSONEncoder` fail silently and freeze the widget. Sound. |

### `MenuBarLabel.onAppear` re-firing and onboarding reopening

`onAppear` does three things (`TokenomicsApp.swift:437-447`):
- sets `UninstallWindowOpener.openWindow` (idempotent)
- opens onboarding **only if** `!hasCompletedOnboarding`
- calls `startPolling()`, which is guarded by `pollingStarted`

`hasCompletedOnboarding` goes back to false only from the debug menu (`DebugMenuView.swift:159`,
`resetOnboardingForDebug`). So an already set-up user can't see onboarding reopen. A user who
**closed** onboarding before finishing it does get it reopened every time the label re-appears.
That's arguably the intended gate, but how often it happens (display changes, menu bar
auto-hide) is a live check.

### Accessibility (only where a control becomes unusable)

- Nothing new reaches "unusable" beyond B14 (tab bar built from tap gestures, with icon-only
  tabs at 4+ brands).
- The `labelsHidden()` switches in Settings → AI Connections (`AIConnectionsView.swift:315`)
  and Notifications (`NotificationsView.swift:208`) announce as "switch, on" with no provider
  name. They're usable when read in order, but indistinguishable in the VoiceOver rotor's
  form-controls list. This is a live check, not a finding.
- The widget ↻ has a label (`"Refresh usage"`). The footer refresh and gear buttons rely on SF
  Symbol default labels.

---

## New findings

### M3-1 (medium): the view model only gets the bridge exporter when the popover is first opened, so after every launch the extension shows frozen Mac numbers

- **Where:** `TokenomicsApp.swift:43-47` is the only assignment
  (`viewModel.macSideStateExporter = appDelegate.macSideStateExporter`, inside
  `PopoverView.onAppear`). The uses all start with `if let exporter = macSideStateExporter`:
  - `UsageViewModel.swift:1156`: native snapshot export after every fetch
  - `:577`: the `refreshWebProviders` command from Refresh and widget ↻
  - `:650`, `:695`: echoing adopted visibility and order
- **What's wrong:** polling starts from `MenuBarLabel.onAppear` at launch, but until the user
  clicks the menu bar icon the exporter is nil. Every native reading is silently not exported.
  The exporter reloads the previous session's `mac-side.json` from disk
  (`MacSideStateExporter.swift:29-35`), so the helper keeps serving the **pre-launch**
  Claude Code / Codex / Copilot / Cursor numbers to Chrome, Edge and Safari.
- **Scenario:** Launch at Login is on, and the Mac boots at 09:00. Claude's 5-hour window was
  at 96 % last night and has since reset. The user works in the browser and checks usage in
  the extension popup, which shows "Claude Code 96 %" from last night. The Mac's menu bar ring
  is correct. This lasts until they first click the menu bar icon, which for a user who only
  glances at the ring or widget may be hours. A widget ↻ in that period also never asks the
  extension to refresh its web pools.
- **How checked:** grep of every `macSideStateExporter` reference. The assignment exists only
  in the popover's `onAppear`, and has since it was added (`21a69d0`, 2026-05-14).
- **Fix:** hand the exporter to the view model before polling starts. For example, give
  `startPolling(exporter:)` a parameter and call it from the `MenuBarLabel` closure in
  `TokenomicsApp.body`, where `appDelegate` is in scope, or set it in
  `applicationDidFinishLaunching` through a shared reference. Then delete the popover
  `onAppear` assignment.
- **Test:** with the A2-8 seam (`UsageViewModel(providers:)` and a stub provider), call
  `startPolling(exporter: tempExporter)` and run one poll. Assert that the temp
  `mac-side.json` contains that provider's native snapshot, without any popover.

### M3-2 (medium): "Disconnect" for Runway, Stability AI (and Copilot with only a PAT) leaves the provider Connected until the app is relaunched

- **Where:**
  - `AIConnectionsView.swift:396-410`: Disconnect deletes the key, then calls
    `redetectProviders()`.
  - `UsageViewModel.swift:842`: `redetectProviders` skips connected providers.
  - `UsageViewModel.swift:1186`: only Claude, ElevenLabs and web pools re-derive on
    `.notAuthenticated`.
  - `RunwayProvider.swift:37-39` and `StableDiffusionProvider` throw `.notAuthenticated`
    when the key is gone.
- **What's wrong:** the provider is `.connected` (Disconnect is only offered for a connected,
  hidden row), so the re-detect does nothing. The next poll (10 min for Runway and Stability)
  throws `.notAuthenticated`, which falls into the generic branch (`:1207`). That branch keeps
  `.connected`, the old usage, and an error nobody sees (A2-3). It stays that way until
  relaunch, when `detectProviders` finally returns `.notInstalled`.
- **Scenario:** the user hides Runway, taps **Disconnect** in Settings → AI Connections, and
  nothing changes. The row still says "API — Connected" with its switch and the Disconnect
  button. Tapping again does nothing. Turning it back on shows the old credit balance as if
  live. Copilot behaves the same when it was connected by PAT only and `gh` isn't signed in
  (round 2 A13 noted Copilot's `.notAuthenticated` also lands in the generic branch).
- **How checked:** read the button, `redetectProviders`, `fetchSingleProvider` and both
  providers. The key really is deleted, so this is a UI/state bug, not a security one.
- **Fix:**
  - Add `UsageViewModel.disconnect(_ id:)`. It deletes the credential, sets
    `providerStates[id]` to `await provider.checkConnection()` with `usage: nil`, calls
    `exporter.clearNativeSnapshot`, and pushes widgets.
  - Separately, add `.runway`, `.stableDiffusion` and `.copilot` to the `.notAuthenticated`
    re-derive list at `:1186`, so an externally removed key also heals on the next poll.
- **Test:** with the A2-8 seam, connect a stub API-key provider, call `disconnect(.runway)`
  with the stub now throwing `.notAuthenticated`, and assert the connection is not
  `.connected` and the usage is nil. Add a second test proving a poll that throws
  `.notAuthenticated` for `.runway` re-derives rather than staying connected.

### M3-3 (low; extension side, cross-area): a visibility toggle made while a bridge send is in flight is overwritten

- **Where:** `extension/src/bridge.ts:258-311`. `doSend` reads `providerVisibility` (step 2),
  awaits `sendNativeMessage`, then writes `mergeVisibility(<that stale copy>, response)`
  (step 6). The order block right below re-reads storage first, and its comment says why
  ("the options page may have saved a reorder while this round trip was in flight"). The
  visibility block doesn't.
- **What's wrong:** `applyVisibilityToggle` writes the toggle to storage and schedules a send
  500 ms later (`bridge.ts:373-381`). The options page and the service worker each have their
  own module state, so one may be mid-send.
- **Scenario:** in the options page the user switches off Midjourney, then Suno about 0.6 s
  later.
  1. The first toggle's send starts at +0.5 s, carrying a map with Midjourney off.
  2. Suno's toggle lands in storage at +0.6 s.
  3. The first send's reply at about +0.7 s writes the stale map plus the Mac's entries back,
     so Suno is on again.
  4. The options page's `storage.onChanged` snaps the switch back.
  5. Suno's own send at +1.1 s reads the reverted map, so the Mac never hears about it.

  The same happens with any single toggle that overlaps the 60 s service-worker heartbeat.
- **How checked:** read `doSend`, `mergeVisibility`, `scheduleBridgeSend`, `sendBridgeBatch`
  and `options-logic.ts`. Not run, because a scratch test file would have to live inside
  `extension/`.
- **Fix:** before the step-6 write, re-read `providerVisibility` from storage and merge the
  response into *that* (`mergeVisibility(latest, responseVisibility)`), as the order block
  already does.
- **Test:** `bridge.test.ts`, "visibility saved during an in-flight send survives the reply".
  Have the mocked `sendNativeMessage` write a new toggle to storage before invoking its
  callback, then assert the toggle is still in storage after `sendBridgeBatch` resolves.

### M3-4 (low): Codex can show 0 % "No active session" with plan "Free" for a poll even with no fallback to another file

- **Where:** `CodexProvider.swift:168-176` and `:232-247`. When the 16 KB tail holds a
  `token_count` line but no *main* windowed `rate_limits` line, `parseLastSessionData`
  returns `SessionData(tokenCount:, rateLimits: nil)`. The `rate_limits` might be null on
  that event, model-specific only (`limit_id` ≠ `codex`), or further back. Because that
  result isn't nil, the scan doesn't move on and doesn't widen. `mapToSnapshot` then builds
  0 % with "No active session", and `inferPlan(nil)` gives "Free".
- **What's wrong:** it's a second, independent trigger for A2-1's false "ready again" /
  repeat-alert chain. It also flips the plan badge to "Free" for that poll.
- **Scenario:** a heavy Codex user at 93 %. One poll lands in this state, the ring drops to
  0 % with "No active session", and the notifications from A2-1 follow. The next poll shows
  93 % again.
- **How checked:** `codex_tail.py` over all 8 rollout files on this Mac, 1,741 line-end
  states:
  - 1,514 give a real windowed reading.
  - 29 give a reading with no token count.
  - **7 are this case** (0 % in the same file).
  - 5 have a mid-character tail (A3).
  - 186 have nothing in the tail (A3's fallback, mostly the first lines of a new session).
- **Fix:** treat "no main windowed rate limit in the tail" like "nothing found". Widen the
  tail (64 KB, 256 KB) before giving up, and return a token-count-only result only when the
  whole file has no main limit. Fold this into the A2/A3 fix.
- **Test:** `ProviderParsingTests.testCodex_tokenCountWithoutMainLimitInTail_keepsWindow`.
  A rollout whose last line is a `token_count` with `rate_limits: null`, preceded by more
  than 16 KB of output and an earlier main-limit line at 93 %, should give 93 %, not 0 %.

### M3-5 (low): at launch the cached numbers don't show, so the menu bar has empty rings and the popover says "Connect a Provider" until each provider's detection finishes

- **Where:** `UsageViewModel.swift:378-388` loads every cached snapshot with
  `connection: .notInstalled`. `visibleProviders` (`:186-195`) drops `.notInstalled`.
  `detectProviders` (`:814-831`) then checks providers **one at a time**, several with a
  network call.
- **What's wrong:** until a provider's own check returns, its cached data is invisible. With
  `visibleProviders` empty and nothing "authed", `menuBarState` is `.unauthenticated` (empty
  rings), and the popover's `mainContent` falls to `LoginView`. The init comment ("so data
  shows instantly") says the opposite was intended.
- **Scenario:** login on hotel Wi-Fi behind a captive portal. Claude's check waits for the
  60 s `URLSession` timeout. For that minute the menu bar shows empty rings at 0 %, and
  opening the popover shows "Connect a Provider". Providers further down the list (Copilot,
  Cursor, ElevenLabs, Runway, Stability, each with a network check) appear one by one later.
  On a good network it's a 1–2 s flash.
- **How checked:** read `init`, `visibleProviders`, `menuBarState`, `detectProviders` and the
  `PopoverView` routing.
- **Fix:** seed cached providers as `.connected(plan: cached.planLabel)` instead of
  `.notInstalled` (detection corrects them moments later), or run `detectProviders` checks in
  a task group so one slow network check doesn't hold the rest.
- **Test:** with the A2-8 seam, give one stub a cached snapshot and a `checkConnection` that
  never returns. Right after `init`, assert `visibleProviders` contains it and `menuBarState`
  isn't `.unauthenticated`.

### M3-6 (low): a small widget set to a specific provider says "Open Tokenomics to sync" forever once that provider is hidden or signed out

- **Where:** `SmallWidgetView.displayProvider` (`TokenomicsWidgetEntryView.swift:160-200`)
  returns nil when the chosen id isn't in the snapshot, which leads to `NoDataView`
  (`:996-1008`). `pushToWidgets` writes only *visible* providers (`UsageViewModel.swift:1107`).
- **What's wrong:** hidden or disconnected providers drop out of the file, so a widget pinned
  to one of them shows an instruction (open the app to sync) that can never fix it.
- **Scenario:** the user keeps a small "Cursor" widget, then hides Cursor in the popover to
  tidy the tabs. The widget turns into "Open Tokenomics to sync". Opening the app changes
  nothing.
- **How checked:** read.
- **Fix:** when a specific selection isn't in the snapshot, say so ("Cursor is hidden or not
  connected"), or fall back to Smart with a small "Smart" caption.
- **Test:** factor `displayProvider` into a static `resolve(selection:providers:)` returning
  an enum (`.provider`, `.missingSelection`, `.noData`). Assert that `.cursor` against
  `[claude]` gives `.missingSelection`.

---

## Needs a live check by the owner

Each item is one observation.

1. **M3-1:** after a restart, don't click the menu bar icon. Run
   `ls -l ~/Library/Application\ Support/Tokenomics/Bridge/mac-side.json` twice, 3 minutes
   apart. The modification time should advance (Codex/Claude polls) but, per M3-1, won't until
   you open the popover once.
2. **B2-7:** with the onboarding window open and focused, click a Codex threshold
   notification. Does the popover open on the Codex tab?
3. **B2-6:** with the app running and the popover closed, tap the medium widget's
   "Tokenomics" share link. Does a share picker appear, and where?
4. **A2-5:** sleep the Mac for 20+ minutes, wake it, and in Console (subsystem
   `com.robstout.tokenomics`) check whether the first `UsageService` fetch after wake logs a
   network error before Wi-Fi reconnected.
5. **`MenuBarLabel.onAppear` re-firing:** start onboarding, close its window without
   finishing, then toggle "Automatically hide and show the menu bar" (or unplug or plug a
   display). Does the onboarding window reopen by itself?
6. **M3-5:** quit Tokenomics, turn Wi-Fi off, relaunch, and click the menu bar icon at once.
   Does it show "Connect a Provider" and empty rings even though you have saved numbers?
7. **VoiceOver:** in Settings → Notifications, open the rotor's Form Controls list. Can you
   tell which provider each "switch" belongs to?
8. **Carried over from round 2, still open:**
   - **A16:** one `/api/oauth/usage` body from a Max 20x or Ultra account. Does
     `five_hour: null` occur?
   - **A11:** the HTTP status `cursor.com/api/usage-summary` returns for a signed-out
     session.
   - **B5/A6:** `log stream --predicate 'subsystem == "com.apple.chrono"'` for a working day,
     watching for reload-budget throttling of `com.robstout.tokenomics.widgets`.
   - **B12:** whether the Login Items row disappears after toggling Launch at Login while it
     needs approval.
   - **B14:** whether VoiceOver can switch popover tabs.
