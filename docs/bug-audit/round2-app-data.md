# Bug audit, round 2, area A: app data layer (adversarial pass)

Scope: verify round 1 (`round1-app-data.md`, A1–A16 + one-line notes), then audit what it left out: NotificationService as driven by the data layer, web-pool/brand aggregation, settings migration, sleep/wake + network changes, and the unit tests themselves.

Method: read-only on `fix/bug-audit` (HEAD `f5745b2`). Every verdict comes from reading the cited code *and its callers*, plus throwaway scripts in the scratchpad (`audit-r2-a/`). Reproduced: A3 (UTF-8 tail decode), A9 (DST), A12 (calendar parse), and A2/A3 against the shape of the real Codex rollout files on this Mac (I only read file names, mtimes, timestamps and `used_percent` values, never tokens). The full unit suite was run with a private derived-data path: **800 passed, 0 failed, 3 skipped**. The app was not launched, and no provider API or credential was touched.

Result: **0 fully refuted**. Several sub-claims were refuted or corrected (A1 severity and its "stays hidden" claim, A6 understated, A11 message text, A14 "silent save"). **14 confirmed, 2 need a live check.** Of the 4 one-line notes, 3 are confirmed and 1 needs a live check. **7 new findings**: 3 medium bugs, 3 low bugs, and 1 medium test-suite finding. A2-7 is only a pointer, because it's folded into A6.

---

## Verdict table

| ID | Verdict | Final severity | One-line reason |
|---|---|---|---|
| A1 | CONFIRMED | **medium** (was high) | `checkConnection` maps every error to `.installedNoAuth`, so the provider disappears. But opening the popover re-detects it, and a revoked key leads to the "found X, add it" nudge, which is a path to recovery. |
| A2 | CONFIRMED | medium | Real rollout files on this Mac show resumed/concurrent sessions written into older-named files. In 22 of 174 rate-limit readings, the name-sorted pick isn't the freshest. |
| A3 | CONFIRMED | low (feeds A2-1) | Reproduced the nil decode. In real logs the rate-limit line sits outside the 16 KB tail in 6% of file states. |
| A4 | CONFIRMED | medium | No code path zeroes a passed window except Codex and web long windows. A2-3 makes it worse: the popover hides the error. |
| A5 | CONFIRMED | medium | Only `~/.claude` and manual Refresh call `noteActivity`. Codex and Gemini (zero-cost local reads) get the 15-min floor too. |
| A6 | CONFIRMED (timestamp) / NEEDS-LIVE-CHECK (budget) | low | Worse than stated: `pushToWidgets` runs after *every* `fetchProvider`, including failures and not-connected re-checks, so there are about 10 `reloadAllTimelines()` per minute. |
| A7 | CONFIRMED (structure) | low | Serial awaits are certain. Offline fails fast, so the stall needs a captive-portal or half-up network. The `gh` hang is unproven. |
| A8 | CONFIRMED (double request, blank after re-auth) / NEEDS-LIVE-CHECK (429) | low | The 5 s connection-cache TTL doesn't cover the gap before the first poll. The re-auth path keeps `usage == nil` for one more interval. |
| A9 | CONFIRMED | low | Reproduced: 23:00 PST on 2026-11-01 and 01:00 PDT on 2026-03-09. Only the label/pace is wrong; the counting is right. |
| A10 | CONFIRMED (cost) / NEEDS-LIVE-CHECK (undercount) | low | Full decode of every session file every 60 s is certain. Whether any message lacks `timestamp` is unknown. |
| A11 | NEEDS-LIVE-CHECK | low | Depends on whether cursor.com answers an expired session with 401 or 403. The popover shows "Cursor authentication expired · Reconnect", not "re-authenticate in your terminal". |
| A12 | CONFIRMED | low | Reproduced: Buddhist calendar gives year 1483, Japanese calendar gives 4044. |
| A13 | CONFIRMED | low (debug/beta only) | Copilot/Cursor/Runway/Stability `.notAuthenticated` falls into the generic branch and stays `.connected` with demo numbers. |
| A14 | PARTLY CONFIRMED | low | Stale `BalanceHistory` on key swap: confirmed. "Save errors are silent": refuted, because `submitAPIKey` verifies immediately and returns `.invalidKey`. Transient keychain read errors: unproven. |
| A15 | CONFIRMED (behaviour) | low | Ranking by short window and the hard-coded "5hr/7day" tooltip are exactly as described. The ranking may be a deliberate choice. |
| A16 | NEEDS-LIVE-CHECK | high *if real* | The project's own extension models `five_hour: null` for Ultra plans (`claude.test.ts:137`). The Mac decoder would fail on every poll for such accounts. |
| note: `moveProvider` index | CONFIRMED | low | Only reachable with `brandAggregation` turned off (default on). |
| note: ElevenLabs 31-day cycle | CONFIRMED | low | Pace dot runs ahead in short months. |
| note: URLError not mapped | CONFIRMED | low | Offline shows "Something went wrong — try again", but only when there's no usage (see A2-3). |
| note: `detectCopilot` uses `gh auth status` | NEEDS-LIVE-CHECK | low | Onboarding-only. Settled by running `gh auth status` offline once. |

---

## Details per round-1 finding

### A1: failed connection check hides Copilot / Cursor / Runway / Stability / ElevenLabs. CONFIRMED, medium

**Evidence.** `CopilotProvider.swift:51-59`, `CursorProvider.swift:40-48`, `RunwayProvider.swift:27-33`, `StableDiffusionProvider.swift:27-33` and `ElevenLabsProvider.swift:75-81` all `catch { return .installedNoAuth }`. `checkConnection` runs on launch (`detectProviders`, `UsageViewModel.swift:814`), on every poll of a provider that isn't connected (`fetchSingleProvider`, `:1124`), and on popover open (`redetectProviders`, `:834`). `.installedNoAuth` is excluded from `visibleProviders` (`:191`), and `pushToWidgets` only writes visible providers (`:1107`).

Revoked-key trace: poll gets a 401, which becomes `.tokenExpired` and then `.authExpired` (`:1198`). The next poll is not connected, so it calls `checkConnection`, which gets a 401 again and returns `.installedNoAuth`. The tab vanishes, and `detectedNotConnected` (`:146`) now offers to "add" it.

**What round 1 overstated.**
- "Stay hidden until their next poll" isn't quite right. `PopoverView.swift:104-106` calls `redetectProviders()` on every popover open, which re-runs `checkConnection` for non-connected providers. So the popover heals it as soon as the user looks.
- The menu bar and widgets do stay wrong until the next poll (5–10 min, or 15 min once idle; see A5). On recovery, the state comes back `.connected` with only the *cached* usage (`usageToKeep`), and fresh numbers take one more interval.
- In the revoked-key case, the nudge leads to the connector, where pasting a new key is the right action. Losing the explicit "API key no longer works" message is the real harm. High overstates it.

**Refined fix.** In each of the five providers, classify the caught error:
- `AppError.tokenExpired` (401) → `.authExpired`.
- Copilot 403/404 (no entitlement) → `.installedNoAuth`.
- `URLError`, `.rateLimited`, `.httpError(5xx)`, `.decodingFailed` → `.connected(plan: <last cached planLabel>)`, mirroring `ClaudeProvider.swift:94-101`.

Do it in one shared helper (`ConnectionVerdict.from(error:cachedPlan:)`) so the five copies can't drift again.

**Tests to add.**
- `ElevenLabsSourceTests`, which already has a `subscriptionFetcher` seam: `testCheckConnection_networkError_staysConnected` (throw `URLError(.notConnectedToInternet)`, expect `.connected`), and `testCheckConnection_401_isAuthExpired`.
- Add the same fetcher seam to Runway/Stability/Copilot/Cursor and add the same two tests to each.

### A2: Codex picks the newest-*named* rollout, not the newest-*written*. CONFIRMED, medium

**Evidence.** `CodexProvider.swift:74-99` sorts year, month, day and file names descending and returns the first file that has data.

On this Mac, `~/.codex/sessions/2026/03/03/` holds three sessions started 16:45, 16:49 and 16:54 (local time). The 16:45 file was last modified the *next* morning, and its rate-limit lines run from `2026-03-03T23:48Z` to `2026-03-04T15:59Z`, interleaved with the 16:54 file. That is a resumed or long-lived session appending to its original folder.

Replaying the selection rule against the real line timestamps, with the `limit_id` main-limit filter applied: **22 of 174 readings** would have shown the other file's older value. In one case the app would have shown an 8% reading from 00:10Z (and, once its reset passed, the zeroed "No recent Codex session") while the user was writing new lines to the 16:45 file at 15:59Z.

**Refined fix.** Walk the last 3 day folders (folder names are start dates, so a resumed session lives in an older folder), collect `.jsonl` URLs with `contentModificationDateKey`, sort by mtime descending, and parse the first few. Better still, parse the top 2–3 and keep the reading whose *event* `timestamp` is newest, because mtime also moves when Codex writes non-rate-limit lines.

**Test to add.** `ProviderParsingTests.testCodex_prefersMostRecentlyWrittenSession`: two temp rollout files, the older-named one with a later mtime and a later event timestamp. Expect its `used_percent`. This needs `CodexProvider.init(sessionsDir:)` as a seam; the current `init()` hard-codes `~/.codex`.

### A3: 16 KB tail decode. CONFIRMED, low on its own

**Evidence.** `String(data:encoding:.utf8)` returns nil for a tail that starts mid-character (reproduced: `audit-r2-a/utf8.swift`). I replayed every line boundary of the 8 real rollout files on this Mac:
- In 102 of 1,647 states (6%), the last rate-limit line starts more than 16 KB before EOF, so the file is skipped.
- In 4 of 1,647, the tail starts on a continuation byte.

Either way `parseLastSessionData` returns nil and the scan falls through to an **older file** (`:95-97`). The fallout is a one-poll flicker of the ring. Its serious consequence is in notifications, filed as A2-1.

**Refined fix.** Decode with `String(decoding:as: UTF8.self)` and drop the first (partial) line. If no main-limit line is found, retry with 64 KB and then 256 KB before moving to another file. Never fall back to a different file *within the same poll* just because the newest file had no line in its tail.

**Tests to add.**
- `testCodex_tailStartingMidCharacter_stillParses`: pad a fixture so byte `size-16384` is the second byte of "─".
- `testCodex_rateLimitLineOutsideTail_widensWindow`: 20 KB tool-output line after the last `token_count`.

### A4: a window whose reset has passed keeps its old % while fetches fail. CONFIRMED, medium

**Evidence.**
- The generic error branch keeps `currentState.usage` (`UsageViewModel.swift:1207-1213`), and so does the non-`AppError` branch (`:1214-1221`).
- The launch cache is loaded verbatim (`:378-388`).
- Only `CodexProvider.window(_:now:)` and `WebCompanionProvider.map` (long window, stale readings) zero a window once `resetsAt` passes. Nothing in `ProviderState`, `menuBarRingData`, `worstOfNUsage`, `MenuBarLabel` or `WidgetDataStore.makeEntries` does.
- The popover hides the error entirely in this state (A2-3), so the only visible hint is "Resetting now" under a full bar.

**Refined fix.** Add one pure function, `ProviderUsageSnapshot.expiringWindows(now:)`. It returns a copy in which any window with `resetsAt <= now` (and not `.distantFuture`) becomes utilization 0 with `sublabelOverride: "Reset — refreshing…"`. Apply it at the three read points (`menuBarRingData`/`worstOfNUsage`, the popover's `usageContent`, and `pushToWidgets`), not in the provider, so cached and frozen snapshots are covered too.

**Test to add.** `WindowUsageTests.testExpiringWindows_zeroesPassedResetOnly`: past reset gives 0 with the override, future reset is unchanged, `.distantFuture` is unchanged.

### A5: idle detection only watches `~/.claude`. CONFIRMED, medium

**Evidence.** `noteActivity()` has exactly two callers: `ActivityMonitor` on `~/.claude` (`UsageViewModel.swift:525-533`) and `refresh()` (`:568`). After 540 s, `isIdle` floors every interval at 900 s (`PollingService.swift:112`), including Codex, Gemini and the 8 web pools, whose fetch is a local file read. The comment at `PollingService.swift:10-13` shows the 15-min floor was a deliberate compromise. The gap is that the activity signal is Claude-only.

`refreshStaleProviders` on popover open uses the *normal* interval, so the popover is fine. The menu bar, widgets and notifications lag by up to 15 min for anyone who isn't touching Claude Code.

**Refined fix.** Cheapest: exempt providers whose `pollInterval <= 60` (all local-file readers) from `idleInterval`, i.e. pass the floor only to network providers. Then also watch `~/.codex/sessions`, `~/.gemini/tmp` and the bridge `ext-side.json` (already watched for refresh) as activity.

**Test to add.** `PollingServiceTests.testIdleFloor_doesNotApplyToLocalProviders`: register `.codex` at 60 s and `.claude` at 180 s, force idle, and assert `.codex` is due after 61 s while `.claude` is not.

### A6: widget "updated" is the last write; reload frequency. CONFIRMED (timestamp) / NEEDS-LIVE-CHECK (budget), low

**Evidence.**
- `WidgetDataStore.write` stamps `updatedAt: Date()` (`:229`) and calls `WidgetReloadGate.reload()`, which calls `reloadAllTimelines()` unless a ↻ hold is active (`:246-249`, `:289-296`).
- Round 1 said "up to about twice a minute". It is about **10 per minute**. `fetchProvider` calls `pushToWidgets()` unconditionally (`UsageViewModel.swift:986`), including after a failed fetch and after a not-connected provider's `checkConnection`. Ten providers poll every 60 s (Codex, Gemini and all 8 web pools, connected or not; `pollInterval` 60 each).
- `refreshBridgeProviders` already avoids this: "reloading widget timelines that often would burn WidgetKit's budget" (`:994-995`). The poll path doesn't.

**Live check for the budget.** Leave the app running for a working day with a desktop widget showing Claude, then compare the widget's numbers with the popover after 17:00. Or watch Console for `chronod` messages mentioning reload budget for `com.robstout.tokenomics.widgets`.

**Refined fix.**
1. In `WidgetDataStore.write`, compare the encoded `providers` array with the last written one and skip the file write and the reload when it is equal.
2. Store per-provider `lastSynced` in `ProviderEntry` and render the *oldest* visible one (or per row) instead of `updatedAt`.

**Test to add.** `WidgetBrandLayoutTests.testWrite_identicalPayload_doesNotRewrite`: write twice to a temp URL and assert the file mtime is unchanged and a reload counter seam is 1.

### A7: one slow provider stalls the poll loop. CONFIRMED (structure), low

**Evidence.**
- The initial tick and every tick `await action(id)` one after another (`PollingService.swift:103-106, 120-123`).
- `fetchProvider` awaits the provider's network call.
- Offline (`NSURLErrorNotConnectedToInternet`), URLSession fails immediately, so the plain-offline case doesn't stall.
- A captive portal or half-dead DNS does hang until the 60 s default timeout. That's up to six network providers (Claude, Copilot, Cursor, ElevenLabs, Runway, Stability) per tick, delaying the 60-second local providers.
- `gh auth token` / `sqlite3` with no timeout: I found no realistic hang trigger. Both write tiny output, so the pipe-buffer deadlock doesn't apply.

**Refined fix.** Run due ids through `withTaskGroup` in the loop, so each provider's latency is its own. Set `request.timeoutInterval = 20` on the remaining requests (Cursor's api2 calls already use 10). Give `Process` a 5 s kill timer, reusing the pattern in `KeychainService.readViaSecurityTool`.

**Test to add.** `PollingServiceTests.testSlowProvider_doesNotDelayOthers`: one action sleeps 2 s for `.claude`; assert `.codex` is called within 100 ms of the tick.

### A8: two Claude requests at launch; re-auth leaves bars empty. CONFIRMED (both), NEEDS-LIVE-CHECK for 429s, low

**Evidence.**
- `detectProviders` runs `ClaudeProvider.checkConnection` first, which does a real fetch (`ClaudeProvider.swift:79-82`). It then runs the other providers' checks, several of them network calls, before polling starts. The initial tick fetches Claude again.
- The 5 s `connectionCacheTTL` (`:39`) caches the *state*, not the snapshot, and `fetchUsage` doesn't consult it. `UsageService` single-flight only merges overlapping requests, not sequential ones.
- Re-auth: from `.authExpired`, either the poll or `redetectProviders` gets `.connected` from `checkConnection`, but `fetchSingleProvider`'s not-connected branch returns `usage: currentState.usage`, which is nil because `usageToKeep` cleared it. Since `refreshStaleProviders` and the poll just marked Claude fetched, the bars stay empty and the menu bar falls back to empty rings or "0%" for up to 3 min.

**Live check for 429.** Quit and relaunch with Console filtered on `UsageService`, five times. Any `429 Rate Limited` within 10 s of launch settles it.

**Refined fix.** Have `ClaudeProvider` keep `lastValidatedSnapshot: (snapshot, at)` from `checkConnection`, and have `fetchUsage()` return it when it's under 60 s old. Then in `fetchSingleProvider`'s not-connected branch, when the new state is `.connected`, call `fetchUsage()` right away. That is cheap for Claude thanks to the reuse, and it is what `refreshBridgeProviders` already does for web pools at `:1005-1007`.

**Test to add.** `ClaudeProviderTests.testFetchAfterCheckConnection_reusesValidatedSnapshot`: count requests on a stub `UsageService`; expect 1.

### A9: Gemini DST reset time. CONFIRMED, low

Reproduced (`audit-r2-a/dst.swift`): `midnightPT + 86400` gives `2026-11-01 23:00 PST` and `2026-03-09 01:00 PDT`. Counting uses `>= midnightPT` and is correct; only the reset label, the pace dot and the widget countdown are off, on 2 days a year.

**Fix.** `calendar.date(byAdding: .day, value: 1, to: midnightPT)` with the Pacific calendar.

**Test to add.** `ProviderParsingTests.testGemini_nextMidnight_onFallBackDay` (make `midnightPacific` and a `nextMidnightPacific` static and test both DST dates).

### A10: Gemini decodes every session file every minute. CONFIRMED (cost), low

The walk and full decode at `GeminiProvider.swift:149-194` are certain. On this Mac there are only 5 session files, so I couldn't measure the cost. The "one bad timestamp drops the whole file" part needs a real session containing a message without `timestamp`. The fixtures and the CLI format I know of always include one, so I'd leave that half unproven.

**Fix.** Skip files whose `contentModificationDate < midnightPT`. Decode `messages` as `[FailableDecodable<GeminiMessage>]`.

**Test to add.** `testGemini_ignoresFilesModifiedBeforeMidnight` (temp dir seam needed).

### A11: Cursor treats 403 as expired. NEEDS-LIVE-CHECK, low

The mapping at `CursorProvider.swift:212` dates from the first Cursor commit (`a06643e`) with no comment. If cursor.com answers a dead session cookie with 403 (plausible for a cookie-auth web route), the mapping is right. Correction to round 1: the user doesn't see "re-authenticate in your terminal". `PopoverView.authExpiredView` shows "Cursor authentication expired" with a **Reconnect** button.

**Settled by** one observation: the status code `usage-summary` returns for a signed-out or expired Cursor session. Sign out of Cursor and watch Console for "Cursor connection check failed".

**Fix if 401.** Map only 401 to `.tokenExpired`.

### A12: Copilot Free reset date parsed with the user's calendar. CONFIRMED, low

Reproduced (`audit-r2-a/cal.swift`): `"2026-12-01"` parses as 1483-12-01 with `th_TH` or `@calendar=buddhist`, and as 4044-12-01 with `ja_JP@calendar=japanese`.
- Buddhist calendar: `pace` = 1 (full pace dot), and `resetTimeText` in the 90% alert says "Resetting now".
- Japanese calendar: `cycleStart` is in 4044 and the pace dot is hidden.

**Fix.** `locale = en_US_POSIX`, `timeZone = UTC`, `calendar = .gregorian`, ideally the same static formatter the paid path uses.

**Test to add.** `CopilotProviderTests.testFreeResetDate_isCalendarIndependent`: parse via a static helper with the formatter's locale forced to `th_TH`, and expect year 2026.

### A13: demo off leaves fake connected providers. CONFIRMED, low (debug/beta only)

Traced: `demoModeEnabled = false` calls `fetchAllProviders()`. Copilot (no gh token) throws `.notAuthenticated`, which isn't in the re-derive list (`:1186`), so it falls to `:1207` and keeps `.connected` plus demo usage. Codex/Gemini `fetchUsage` succeeds with zeros even when nothing is installed. Stable builds can't reach it (`BuildInfo.showsDebugTools` guard).

**Fix.** On demo off, reset `providerStates` from `SettingsService.cachedUsage` (as `init` does), then `await detectProviders()`, then fetch.

**Test.** Needs the VM seam described in A2-8.

### A14: API-key Keychain handling. PARTLY CONFIRMED, low

- **Stale `BalanceHistory` on key swap: confirmed.** The history keys `stableDiffusion_balanceHistory` / `runway_balanceHistory` are never cleared. `APIKeyConnector.submitAPIKey` (`:163-168`) saves the new key and then calls `fetchUsage()`, which records the new balance into the old history. A lower balance doesn't start a new cycle, so the bar shows `(old start - new balance)/old start` immediately.
- **"Save errors are silent": refuted.** If `SecItemAdd` fails, the verification `fetchUsage()` reads no key, throws `.notAuthenticated`, and `classify` returns `.invalidKey`. The user sees a rejection, though the wording blames the key rather than the Keychain.
- **Transient read errors: unproven.** The items are created by Tokenomics itself (in its own ACL), so `errSecInteractionNotAllowed` during the Claude read window shouldn't apply. If it does, the effect for Runway/Stability is an error line, not disappearance (generic branch). ElevenLabs re-derives and can drop to `.notInstalled`.

**Fix.** Delete both history keys in `APIKeyService.save`/`delete` for those providers.

**Test to add.** `RunwayProviderTests.testRecordBalance_afterKeyChange_startsNewCycle` (after a reset helper exists).

### A15: smart mode ranks by short window; tooltip labels hard-coded. CONFIRMED (behaviour), low

`worstOfNUsage` (`:298-302`) and `menuBarTooltip` (`:318-329`) are as described, and `MenuBarLabel.activeUsage` uses them (`TokenomicsApp.swift:470-476`). No comment, doc or commit marks the short-window ranking as intentional. Rob should decide whether "worst" means "most constraining". The tooltip and VoiceOver label are plainly wrong for Copilot, Gemini, ElevenLabs and web pools: they read "5hr" for a monthly meter.

**Fix.** Rank by `max(short, long ?? 0)`, and build the tooltip from `WindowUsage.label`.

**Test to add.** A static `worstOf(_ snapshots:)` helper with a test where a 100% weekly beats a 40% short window.

### A16: Claude decoder is strict about `five_hour` / `seven_day`. NEEDS-LIVE-CHECK, high if real

New evidence: the extension's Claude mapper treats `five_hour: null` as the **Ultra** shape ("Plans without a session limit (Ultra) have no 5-hour window at all", `extension/src/claude-map.ts:121-133`, test `claude.test.ts:137`). If `/api/oauth/usage` returns the same for Ultra seats, then `UsageData.fiveHour: UsagePeriod` (non-optional, `UsageData.swift:5`) fails to decode on every poll, and an Ultra user's Claude tab shows "Couldn't read usage data" forever.

**Settled by** one `/api/oauth/usage` response body from an Ultra (or Max 20x) account. The app already logs the raw body on decode failure (`UsageService.swift:134-136`), so a Console screenshot from such a user is enough.

**Fix.** Make `fiveHour`/`sevenDay` optional. When `fiveHour` is nil, promote the weekly window to `shortWindow`, as the extension does. Also make `UsagePeriod.utilization` optional with a default of 0.

**Test to add.** `UsageDataTests.testDecode_ultraShape_nullFiveHour`.

---

## New findings

### A2-1 (medium): Codex read flicker fires false "ready again" and repeat threshold alerts

**Where:** `CodexProvider.swift:93-97` (fall back to the next file when the newest has no line in its 16 KB tail), `UsageViewModel.swift:1144-1150` (every successful fetch is evaluated), `NotificationService.swift:192-220` (celebration) and `:269-291` (re-arm).

**What's wrong:** A3 and A2 make Codex return an *older* reading for a single poll: the previous session's window, or 0% with "No recent Codex session" when that window has expired. NotificationService treats it as real:
1. `trackExhaustion`: the key was exhausted at ≥ threshold and is now below threshold/2, so it posts "Codex CLI 5-Hour Window is ready again" and queues the celebration screen for the next popover open.
2. `evaluateWindow`: `.alerted` with utilization below floor re-arms to `.idle`.
3. The next poll reads the real 95% again, so it fires "Codex CLI 5-Hour Window at 95%" again.

**Scenario:** A heavy Codex user at 92% of the 5-hour window runs a command with large output (more than 16 KB after the last `token_count`). That happens in about 6% of file states in real logs. Within a minute they get "ready again" (and a celebration screen when they next click the menu bar) followed by "at 92%". This repeats every time it happens during the session.

**Confidence:** high for the chain, traced end to end. The trigger frequency comes from replaying real logs.

**Fix:** Fix A3/A2 first. As defence in depth, in `trackExhaustion` only celebrate when `window.resetsAt` from the *previous* exhausted reading has passed (store `resetsAt` with the exhausted key), not merely when utilization dropped.

**Test:** `NotificationServiceTests.testCelebration_notForDropBeforeReset`: exhaust at 95% with `resetsAt` = now+1h, evaluate 0%, and assert no pending celebration. Use the injected fake center to assert no `add` call.

### A2-2 (medium): Gemini's `.unavailable` state has no UI. Frozen bars, endless spinner, and the reason is never shown

**Where:** `GeminiProvider.swift:50-57` returns `.unavailable(reason:)`. `UsageViewModel.visibleProviders` (`:189`) shows it. `usageToKeep` (`:944-951`) keeps its usage. `PopoverView.providerContent` (`:430-470`) has no `.unavailable` branch.

**What's wrong:** The comment says the state exists to "say so instead of drawing 0% bars", but nothing in the popover, menu bar or widget reads the reason. For a personal-Google Gemini CLI user who had picked the **Free** plan (the old default choice):
- **Popover:** the cached snapshot from their last fetch before upgrading is loaded at launch and kept, so the Gemini tab shows frozen bars with "N of 1,000 requests today" and the pace of a long-gone day. With no cache it shows `loadingView`, a spinner that never ends, because nothing ever fetches an unconnected provider.
- **Smart mode and widgets:** the frozen numbers feed the menu bar ring and a widget row indefinitely.
- **Menu bar with Gemini as the only visible provider and no cache:** `menuBarState` gives `.loading`, because `needsReauthorization` doesn't include `.unavailable`, so the bar shows empty rings at "0%".

(With plan nil, the plan picker shows instead, which is fine.)

**Scenario:** A user upgrades from 2.9 to 2.10.x with Gemini CLI signed in personally and plan "Free". The Gemini tab keeps their last day's numbers forever and never tells them Google ended personal access.

**Confidence:** high, from tracing the state through every consumer.

**Fix:**
- Treat `.unavailable` like re-auth states in `usageToKeep` (drop usage).
- Add an `unavailableView(reason:)` branch in `providerContent` with a "Choose plan" button for Gemini.
- Include `.unavailable` in the `menuBarState` "every provider needs action" check, or hide `.unavailable` providers from `visibleProviders` unless their tab is selected.

**Test:** A static `usageToKeep(_:for:)` test for `.unavailable`, and a `menuBarState` static helper test.

### A2-3 (medium): when old numbers exist, fetch errors are invisible and the footer says "Updated just now"

**Where:** `PopoverView.swift:464-467` (`errorView` only when `state.usage == nil`), `SyncFooterView.swift:21-33` + `UsageViewModel.lastSynced` (`:332-336`, the *max* across all providers), `isShowingStaleData` (`:344-351`, only `.rateLimited`, shown only as a hover tooltip).

**What's wrong:** Any provider whose fetch fails while it still has a snapshot keeps rendering that snapshot with no error. That covers network errors, 5xx, decode failures, Cursor/Copilot transient errors and A4's past-reset windows. The footer's "Updated just now" comes from whichever provider fetched most recently (Codex, Gemini and web pools refresh every 60 s), so it actively vouches for stale numbers.

**Scenario:** Claude's endpoint has returned 500s for 40 minutes. The Claude tab shows the 13:00 numbers, the footer says "Updated just now", and nothing on screen says Claude is failing. Same after waking offline (A2-5).

**Confidence:** high, from reading.

**Fix:** Render a one-line per-pool status ("Couldn't refresh · last read 40m ago") whenever `state.error != nil && state.usage != nil`, using that pool's own `lastSynced`. Make the footer use the selected tab's (or the oldest visible) `lastSynced`.

**Test:** A pure `syncText(for: ProviderState, now:)` helper test: an error plus usage gives the age-of-reading text.

### A2-4 (low): threshold alerts repeat on every launch, login and update while usage stays high

**Where:** `NotificationService.alertStates` is in-memory only (`:85`). The reset-celebration state *is* persisted (`exhaustedWindows`), so the two halves disagree.

**What's wrong:** After any relaunch (login item at boot, Sparkle update, Quit/reopen), every window still at or above its threshold is `.idle`, and the first successful fetch fires the alert again.

**Scenario:** Weekly alerts ("Long" or "Both") are on, and Claude's 7-day window sits at 91% for three days. The user gets "Claude 7-Day Window at 91%" every morning at login and again after each update.

**Confidence:** high.

**Fix:** Persist `alertStates` (as `[String: String]` in UserDefaults, like `exhaustedWindows`) and include them in `PreservedDefaults.notificationKeys`.

**Test:** `testAlert_notRepeatedAfterRelaunch`: evaluate 91% on service A, create service B, evaluate 91%, and assert the fake center saw exactly one `add`.

### A2-5 (low, confidence medium): no sleep/wake or network-change handling

**Where:** No `NSWorkspace.didWakeNotification`, `NWPathMonitor` or `screensDidWake` observer anywhere in `Tokenomics/` (grep). `PollingService` sleeps with `Task.sleep(for:)`, and `isIdle` is based on `lastActivity`, which predates the sleep.

**What's wrong:**
1. After any sleep longer than 9 min, the app wakes in idle mode, so every interval is floored at 15 min until `~/.claude` changes.
2. The first post-wake tick fetches every provider at once, often before Wi-Fi has rejoined. `URLSession.shared` doesn't wait for connectivity, so it fails fast and the generic branch keeps the pre-sleep numbers (A4, A2-3).
3. The next retry is 15 min later. Opening the popover within 3 min doesn't help either: `claimStaleProviders` sees Claude as freshly "fetched" at wake.

Network changes have the same gap. Nothing re-polls when connectivity returns, which also prolongs A1's launch case.

**Scenario:** A laptop opens at 09:00 after a night asleep. The menu bar and widget show last night's Claude 100% (reset long ago) with "Updated just now" until about 09:15, unless the user starts Claude Code.

**Confidence:** medium. The idle floor after wake is certain. Whether the wake tick beats Wi-Fi depends on the clock `Task.sleep` uses across sleep.

**Live check:** Sleep for 20+ min, wake, and read the Console `PollingService`/`UsageService` lines for the timestamp of the first fetch and its error.

**Fix:** Observe `didWakeNotification` and call `pollingService.noteActivity()`. Add an `NWPathMonitor` that, on `.satisfied` after `.unsatisfied`, re-runs `redetectProviders()` and fetches providers whose last attempt failed. Optionally delay the wake fetch until the path is satisfied.

**Test:** `PollingServiceTests.testWake_clearsIdle` (a `noteActivity` call path is already testable).

### A2-6 (low): Claude per-model weekly caps never alert and never reach the menu bar

**Where:** `ClaudeProvider.scopedWeeklyWindows` produces `extraWindows`. Only `PopoverView.swift:497` reads them. `NotificationService.evaluate`, `trackExhaustion`, `worstOfNUsage` and `WidgetDataStore.makeEntries` ignore them.

**Scenario:** The "Fable Weekly" cap hits 100% while the 5-hour and 7-day windows are at 30%/40%. Requests to that model fail, and there's no notification, no menu bar sign and no widget sign. It's visible only inside the popover.

**Confidence:** high, from reading. Whether it matters depends on how often scoped caps bind.

**Fix:** Evaluate `extraWindows` in `NotificationService` under a `"extra_<label>"` key when the alert window is "Both".

**Test:** `testExtraWindow_atLimit_firesAlert`.

### A2-7 (low): pushing to widgets after a failed or not-connected fetch rewrites the snapshot every tick

This is folded into A6 above (≈10 reloads per minute). It's listed here only so round 3 doesn't count it separately.

### A2-8 (test suite, medium for regression risk): the core notification and fetch state machines aren't tested; several tests can't fail

**Evidence:**
- **`NotificationServiceTests`: 7 tests assert nothing.** `testHysteresis_atThreshold_transitions_idleToAlerted`, `_belowThreshold_staysIdle`, `_noRearmAboveFloor`, `_belowFloor_rearmsForNextCrossing`, `_disabledConfig_noTransitions`, `testEvaluate_disconnectedProvider_isNoOp` and `_perProviderIsolation` end with "No crash = pass". Breaking every comparison in `evaluateWindow` would keep them green. The `NotificationCenterProtocol` seam that would make them real already exists (`NotificationService.swift:10-16`) but isn't used.
- **The same tests construct `NotificationService()` with the real `UNUserNotificationCenter`.** The test host is the app (`com.robstout.tokenomics`, `project.yml:131`). If that bundle id has notification permission on the dev Mac, running the suite can post real "Claude 5-Hour Window at 80%" and "ready again" banners. The file's header comment claims permission "won't be granted in the test process sandbox". Live check: look at Notification Center right after a test run.
- **`UsageServiceTests.testResetRateLimit_clearsState`** and **`MacSideStateExporterTests.testLastWrittenAt_isNilBeforeFirstWrite`** assert nothing.
- **`WidgetBrandLayoutTests.testFlagOff_snapshot_providerCountForMediumMaxVisible` / `…LargeMaxVisible`** compute `prefix(3)`/`prefix(7)` inside the test and assert the result. That's a tautology; the widget's real cap code isn't exercised.
- **`SettingsServiceTests.testTogglePin_*`** test `SettingsService.togglePin`, a multi-pin toggle the app never calls. The app uses `UsageViewModel.togglePin`, which is radio behaviour. The tests guard dead code with different semantics.
- **There is no test of `UsageViewModel.fetchSingleProvider` / `applyFetched` / `usageToKeep` / `menuBarState`.** The `providers` dictionary is hard-coded (`UsageViewModel.swift:97-112`), so A1, A4, A8, A13, A2-2 and A2-3 can't be regression-tested.

**Fix:**
- Inject `FakeNotificationCenter` into every `NotificationServiceTests` case and assert `add` counts and identifiers.
- Add `init(providers:)` to `UsageViewModel` (defaulting to today's dictionary), plus a stub `UsageProvider` actor, so the state machine gets real tests.
- Delete or rewrite the tautological and dead-code tests.

---

## Still not covered (for round 3)

- **Bridge sync semantics.** `ProviderVisibilitySync` adopts any extension setting newer than a missing local stamp, and unhidden Mac providers are deliberately left unstamped. Whether the extension ever *writes* entries for native providers (claude/codex/…) with `enabled:false` by default, which would hide them on the Mac at first sync, needs the extension side (`extension/src/bridge.ts:199-311`, popup/options defaults). Also not covered: `MacSideStateExporter` and `WebCompanionService` file watching.
- **Connector ↔ poll races.** A poll that started before the user saved a new API key can overwrite the freshly connected state with `.authExpired` (`applyFetched` only guards not-connected→not-connected). I didn't trace it fully.
- **Cursor `sqlite3` reading `state.vscdb` while Cursor holds a write lock.** If the DB isn't in WAL mode, `sqlite3` exits non-zero right away, `readAccessToken` returns nil, and Cursor goes `.installedNoAuth` (A1 path). Needs the DB's `journal_mode`.
- **Widget extension rendering and timelines.** Includes whether the WidgetKit reload budget applies to an `LSUIElement` app (A6).
- **`DocSnapshotTests`** (skipped unless `RENDER_DOCS=1`) sets `demoModeEnabled = true`, and `applyDemoData` then writes fixture data into the *live* App Group widget file (no `widgetStoreURL`). Only matters when rendering docs.
- **Real-world shapes still unverified:** Claude Ultra / Team / Enterprise `/api/oauth/usage` (A16), Cursor's expired-session status (A11), current Gemini CLI session format (A10).
