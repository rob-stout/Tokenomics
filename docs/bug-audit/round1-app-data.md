# Bug audit, round 1, area A: app data layer

Scope: `Tokenomics/Services/` providers + plumbing, `Tokenomics/Models/`, `UsageViewModel`.
Method: read-only review on branch `fix/bug-audit`; two suspicions reproduced with throwaway Swift scripts (no app launch, no real credentials, no provider API calls). Unit tests were not run.

Summary: 0 critical, 1 high, 7 medium, 8 low.

---

## A1 (high): a failed connection check makes Copilot, Cursor, Runway, Stability and ElevenLabs disappear

**Where:** `CopilotProvider.swift:55-59`, `CursorProvider.swift:45-48`, `RunwayProvider.swift:30-33`, `StableDiffusionProvider.swift:30-33`, `ElevenLabsProvider.swift:78-81`. Consumed by `UsageViewModel.swift:184-195` (`visibleProviders`), `:814-831` (`detectProviders`) and `:1124-1136` (`fetchSingleProvider`, not-connected branch).

**What's wrong:** For these providers, `checkConnection()` turns every error into `.installedNoAuth`: no network, DNS failure, timeout, 5xx, 429 and a revoked key all look the same. `.installedNoAuth` is filtered out of `visibleProviders`, so the tab, its share of the menu-bar ring and its widget row all go away. The detection nudge then offers to "add" a provider the user already set up. Claude handles this correctly: its network errors keep `.connected` (`ClaudeProvider.swift:94-101`).

**Scenarios:**
1. Tokenomics runs as a login item and Wi-Fi isn't up yet. `detectProviders()` runs at launch and every one of these providers comes back `.installedNoAuth`. They stay hidden until their next poll: 5 min for Copilot, Cursor and ElevenLabs, 10 min for Runway and Stability. Widgets also drop those rows, because `pushToWidgets` only writes visible providers.
2. A Runway or ElevenLabs key is revoked. The first poll gets a 401, so the state becomes `.authExpired` with "API key no longer works — update it in Settings". The next poll goes through the not-connected branch, `checkConnection` gets a 401, and the state becomes `.installedNoAuth`. The tab and its message vanish, and if that was the only provider, the menu bar falls back to the empty "unauthenticated" ring. Copilot does the same thing when its gh token expires.

**Confidence:** high, from reading the code and tracing the state machine.

**Fix:** Return `.installedNoAuth` only when there is no credential or the account has no Copilot/Cursor entitlement. Map 401 to `.authExpired`, and map transport errors, 429 and 5xx to `.connected(plan: cached plan)`, the same way ClaudeProvider does.

---

## A2 (medium): Codex reads the most recently *started* session file, not the most recently *written* one

**Where:** `CodexProvider.swift:69-104`

**What's wrong:** `findLatestSessionData` sorts the year, month, day and `rollout-<start-time>-<uuid>.jsonl` names in descending order and returns the first file that has data. Rate limits are account-wide, so the freshest numbers are in whichever file was written last. That can be an older file: a long session started earlier that is still running, or (from memory, not verified) a `codex resume` that appends to the original rollout in an older date folder.

**Scenario:** Session A starts at 09:00 and is still running at 15:00 with the 5-hour window at 70%. Session B started at 10:00 and ended at 10:30 at 20%. Tokenomics shows 20% all afternoon. Once B's reset time passes, it shows 0% "No recent Codex session" while the user is actively in Codex.

**Confidence:** medium. The selection logic is certain from reading; how often it happens depends on Codex's concurrent-session and resume behaviour.

**Fix:** Collect `.jsonl` files from the last few day folders and choose by `contentModificationDate` (newest first), not by name.

---

## A3 (medium): the Codex tail read drops a whole file when the 16 KB cut lands inside a UTF-8 character or after a long line

**Where:** `CodexProvider.swift:116-120` (and the line scan at `:122-169`)

**What's wrong:**
- The provider seeks to `fileSize - 16384` and decodes with `String(data:encoding: .utf8)`. If that offset falls on a UTF-8 continuation byte, the decode returns nil and the entire file is skipped. Codex writes non-ASCII text raw, without `\u` escapes. That includes em dashes, arrows, ✓, box-drawing characters in tool output, and any CJK or accented prompt text.
- If the last `token_count`/`rate_limits` line is followed by more than 16 KB of other lines (for example a large tool output mid-turn), nothing is found and the provider falls back to the next-older file.

Either way the value shown comes from an older session. It flickers back and forth as the file grows.

**Scenario:** A user writing Japanese prompts, or getting `tree` output in a session, sees the Codex ring jump between the real value and an old one, or 0% "No recent Codex session", from one 60-second poll to the next.

**Confidence:** high for the UTF-8 case. Reproduced with a scratch script: a 16 KB tail starting inside "─" decodes to `nil`. Medium for the long-line case (read only).

**Fix:** Decode lossily (`String(decoding: tailData, as: UTF8.self)`) or skip to the first `\n` before decoding. If no rate_limits line is found, widen the window (for example 64 KB, then 256 KB) before giving up on the file.

---

## A4 (medium): a window whose reset has passed keeps showing its old percentage while fetches fail

**Where:** `UsageViewModel.swift:1207-1213` (the generic error branch keeps `currentState.usage`), `:379-388` (cached snapshots loaded at launch), `Provider.swift:600-601` (`timeUntilReset` → "Resetting now"). Codex handles this case (`CodexProvider.swift:220-230`); Claude, Copilot, Cursor, ElevenLabs and the API-key providers do not.

**What's wrong:** When a fetch fails with a rate limit, network error or 5xx, the last snapshot stays on screen unchanged. Once its `resetsAt` passes, the window has started over, but the ring, menu-bar %, colour state (`UsageState`) and widgets still show the old number.

**Scenario:** Claude's 5-hour window is at 100% with a reset at 14:00. At 13:30 the usage endpoint starts returning 429s, and the backoff grows to 40–60 min. Until about 15:00 the menu bar stays red at 100% and the tab says "Resetting now", although the user can use Claude again. The same happens when a laptop wakes offline, or when the app launches with yesterday's cached 95%.

**Confidence:** high, from reading.

**Fix:** When building the displayed state, zero any window whose `resetsAt` is in the past (keep the label, show a "reset, refreshing…" sublabel), the way `CodexProvider.window(_:now:)` already does.

---

## A5 (medium): activity-aware polling only watches `~/.claude`, so everyone else is stuck on the 15-minute idle cadence

**Where:** `ActivityMonitor.swift:22`, `PollingService.swift:59-61,112`, `UsageViewModel.swift:525-533`

**What's wrong:** Nine minutes after launch, `isIdle` is true unless something writes inside `~/.claude`. Each provider's interval is then floored at 900 s. A Codex, Gemini, Copilot or Cursor user who never touches Claude Code stays in idle mode for as long as the app runs. The header comment admits ActivityMonitor "only watches ~/.claude". Opening the popover refreshes the data, but the menu bar ring, notifications and widgets lag by up to 15 minutes while the user is actively working.

**Scenario:** A Codex-only user crosses 90% of the 5-hour window. The menu bar and the 90% notification show it up to 15 minutes later.

**Confidence:** high, from reading.

**Fix:** Also watch `~/.codex/sessions` and `~/.gemini/tmp`, and treat a changed reading from any provider as activity. Or drop the idle floor for local-file providers, which cost nothing to poll.

---

## A6 (medium): the widget's "updated" time is the last write, not the age of the data

**Where:** `WidgetDataStore.swift:229` (`updatedAt: Date()`), `UsageViewModel.swift:1106-1116`. The widget shows it at `TokenomicsWidgetEntryView.swift:457/510/574` (one-line note; the widget UI is outside this area).

**What's wrong:** Every successful fetch of any provider rewrites the whole snapshot, including other providers' frozen usage, with `updatedAt = now`. Codex and Gemini fetch every minute, so the widget always says "updated just now", even when Claude's numbers are an hour old because of a 429 backoff or a network error. The per-provider `lastSynced` the VM already tracks is thrown away. Related guess: `write` calls `reloadAllTimelines()` on every fetch, up to about twice a minute. If WidgetKit's reload budget applies to a background agent app, widgets would stop updating later in the day. I haven't verified this.

**Confidence:** high for the timestamp (read); guess for the reload budget.

**Fix:** Store per-provider `lastSynced` (or the oldest one) in `ProviderEntry`/`WidgetSnapshot` and show that. Skip the reload when the encoded payload hasn't changed.

---

## A7 (medium): one slow or hung provider stalls polling for all providers

**Where:** `PollingService.swift:103-106, 120-123` (each `await action(id)` runs one after another), `CopilotProvider.swift:82-95` (`gh auth token` via `Process` + `waitUntilExit()` with no timeout), `CursorProvider.swift:85-97` (`/usr/bin/sqlite3` with no timeout), and network requests on `URLSession.shared` with the default 60 s timeout (Copilot, ElevenLabs, Runway, Stability, Cursor usage-summary, Claude).

**What's wrong:** The poll loop awaits each due provider in turn. If the Wi-Fi is connected but has no internet (hotel or captive portal), every network provider waits about 60 s to fail, so Codex and Gemini, which should update every minute, slip by several minutes per tick. If `gh auth token` ever blocks (keyring prompt, hung credential helper; this trigger is a guess), the Copilot actor and the whole poll loop stop for good. Every provider freezes and nothing reports an error. `waitUntilExit()` also ties up a cooperative-pool thread.

**Confidence:** the structure is certain from reading; the hang trigger is a guess.

**Fix:** Run due providers concurrently in a task group, so one slow provider can't hold up the rest. Add a few-second timeout to the `gh`/`sqlite3` subprocesses (like `KeychainService.readViaSecurityTool`), and a 15–20 s `timeoutInterval` to the API requests.

---

## A8 (medium, impact partly a guess): two Claude usage requests a few seconds apart at launch, and the validation result is thrown away

**Where:** `ClaudeProvider.swift:79-82` (`checkConnection` does a real fetch), `UsageViewModel.swift:436-452` (`detectProviders()` and then the poll loop's immediate first tick), `:1124-1136` (a not-connected → connected transition returns with `usage` still nil)

**What's wrong:** At every launch, `checkConnection()` calls `/api/oauth/usage` and throws away the snapshot. A few seconds later the initial poll calls the endpoint again. The code's own notes say this endpoint is touchy about bursts (3-minute floor, 429 with Retry-After: 0). Separately, when Claude goes from `.authExpired` to `.connected` during a poll or popover redetect, the validated snapshot is dropped again. The tab and ring then stay empty until the next 3-minute tick.

**Scenario:** The app launches, the second request gets a 429, and Claude shows cached numbers with "Couldn't load usage data" for 5 minutes. Or: the user re-logs into Claude Code, opens the popover, sees "connected" with empty bars, and has to wait up to 3 minutes.

**Confidence:** the double request is certain from reading; whether it actually causes 429s is a guess.

**Fix:** Have `checkConnection` keep the snapshot it fetched (or expose a `lastSnapshot`) so the VM can use it, and mark Claude as fetched in `PollingService` after detection.

---

## A9 (low): Gemini's "resets at" is an hour off on DST change days

**Where:** `GeminiProvider.swift:92` (`midnightPT.addingTimeInterval(86400)`)

**What's wrong / scenario:** On spring-forward day (2026-03-08) the reset shows 01:00 PDT instead of midnight. On fall-back day (2026-11-01) it shows 23:00 PST the same evening. From 23:00 to midnight the bar says "Resetting now", but requests are still counted against the old day.

**Confidence:** high. Reproduced with a scratch script: the app gives `2026-11-01 23:00 PST` where the correct answer is `2026-11-02 00:00 PST`.

**Fix:** `calendar.date(byAdding: .day, value: 1, to: midnightPT)` using the same Pacific calendar.

---

## A10 (low): Gemini decodes every session file it has ever written, every minute

**Where:** `GeminiProvider.swift:149-194`

**What's wrong:** Every 60 s poll walks all of `~/.gemini/tmp/*/chats/session-*.json` and fully decodes each file, then throws away everything older than midnight PT. History keeps growing (the CLI doesn't prune by default, as far as I know), so CPU and battery cost grow without limit for a number that only needs today's files. A single bad message timestamp also makes the whole file fail to decode, so that day's requests are undercounted.

**Confidence:** the logic is certain from reading; the size of the cost is a guess.

**Fix:** Skip files whose modification date is before `midnightPT` before reading them, and decode messages leniently (`try?` per message).

---

## A11 (low): Cursor treats any 403 as an expired login

**Where:** `CursorProvider.swift:212` (`case 401, 403: throw AppError.tokenExpired`)

**What's wrong / scenario:** A transient Cloudflare or edge 403 from cursor.com clears Cursor's usage, flips it to `.authExpired`, and shows "Session expired — re-authenticate in your terminal". Cursor has no terminal sign-in. The next poll's `checkConnection` usually succeeds, but the usage only comes back one interval after that, so the bars are blank for 5–10 min. The Claude code explicitly treats 403 as transient for this reason.

**Confidence:** medium, from reading.

**Fix:** Map only 401 to `tokenExpired`; treat 403 as `httpError` and keep the last usage.

---

## A12 (low): Copilot Free reset date is parsed with the user's calendar and time zone

**Where:** `CopilotProvider.swift:208-211`

**What's wrong / scenario:** The `limited_user_reset_date` formatter has no `en_US_POSIX` locale and no UTC time zone. The paid path at `:447-450` sets both. With a Buddhist or Japanese calendar selected in macOS, "2026-12-01" parses as a date centuries in the past, so the bar shows "Resetting now" and a full pace dot. In other time zones the reset is off by the UTC offset.

**Confidence:** high, from reading. The calendar effect follows from how `DateFormatter` works; I didn't run it.

**Fix:** Reuse the paid path's POSIX/UTC formatter.

---

## A13 (low, beta/debug builds only): turning demo mode off leaves fake "connected" providers with demo numbers

**Where:** `UsageViewModel.swift:85-88` (demo off → `fetchAllProviders()`), `:1186-1213`

**What's wrong / scenario:** Demo mode marks every provider `.connected` with fixture usage. When it's turned off, a provider the user doesn't actually have (Copilot without gh, Cursor, Runway, Stability) throws `.notAuthenticated`. Only Claude, ElevenLabs and web pools re-derive their state from that error, so these stay `.connected` with the demo numbers and an error, in the popover and in widgets, until the app is relaunched. Codex and Gemini never throw, so they show as connected at 0% even when not installed.

**Confidence:** high, from reading.

**Fix:** On demo off, reset `providerStates` from the cache (as `init` does) and run `detectProviders()` before fetching.

---

## A14 (low): API-key Keychain errors look like "no key", and save errors are silent

**Where:** `APIKeyService.swift:26-35` (read: any non-success status → nil), `:48-51` (save: logged only). Also `BalanceHistory` (`StableDiffusionProvider.swift:146-213`) is never cleared when the key changes or is removed.

**What's wrong / scenario:**
- A transient Keychain failure (keychain locked, `errSecInteractionNotAllowed` while the Claude read has turned interaction off process-wide, and so on) makes ElevenLabs, Runway or Stability report `.notInstalled` and drop off until the next poll. For ElevenLabs it also flips `isBridgeFed`.
- A failed `save` gives the user no feedback.
- Swapping in a key for a different account keeps the old `cycleStartBalance`. Moving from a 1,000-credit account to a 100-credit one shows 90% used immediately.

**Confidence:** medium, from reading (whether the interaction-off overlap matters is a guess).

**Fix:** Return a tri-state from `read` (key / none / error) and keep the previous state on error. Surface the save status to the connector. Clear the history key when the key is saved or deleted.

---

## A15 (low): Smart-mode menu bar ranks providers by short window only; tooltip labels are hard-coded

**Where:** `UsageViewModel.swift:298-302` (`worstOfNUsage`), `:287` (`UsageState` from the short window only), `:318-329` (tooltip says "5hr … | 7day …" for every provider)

**What's wrong / scenario:**
- Claude's weekly window is at 100% (blocked for days) and its 5-hour window is at 0%, while Codex is at 40%. Smart mode shows Codex at 40% in green, and the blocking limit doesn't show anywhere in the menu bar.
- The tooltip and VoiceOver label read "5hr" for a monthly Copilot meter or Gemini's "tokens today", and "7day" for Gemini's requests.

**Confidence:** high, from reading. The ranking may be a design choice, but the outcome above is probably not what was intended.

**Fix:** Rank by `max(short, long)` (or by whichever window is depleted), and build the tooltip from `WindowUsage.label`.

---

## A16 (low, guess): the Claude response model is strict about fields other parsers treat as optional

**Where:** `UsageData.swift:5-6` (`fiveHour`, `sevenDay` non-optional), `:64` (`utilization: Double` non-optional)

**What's wrong:** If Anthropic returns `"seven_day": null` or `"utilization": null` (third-party monitors model these as optional, presumably for some seat types), decoding fails. The user then sees "Couldn't read usage data" on every poll and no numbers at all. I have no captured response showing this.

**Fix:** Make them optional and show "No usage yet" for a missing window, like the nil-`resets_at` handling.

---

## Smaller notes (one line each, low)

- `UsageViewModel.moveProvider(_:toIndex:)` (`:709-717`) treats the index as a position in the full provider order, but `ProviderTabView` passes a position among *visible* tabs. Only the legacy (brandAggregation off) path is affected.
- `ElevenLabsProvider.cycleDuration` (`:138-140`) is a fixed 31 days, so the pace dot starts about 10% ahead in a 28-day cycle.
- URLSession `URLError`s are never mapped to `AppError.networkUnavailable`, so being offline shows "Something went wrong — try again" instead of "No network connection" (`UsageViewModel.swift:1214-1221`).
- `DetectionService.detectCopilot` (`:216`) runs `gh auth status`, which validates the token over the network (despite "No network calls" in the header), and only checks two fixed gh paths. Offline, or with gh installed through mise or nix, onboarding pre-detection misses Copilot.
- Other areas (one line each): `WebPoolFreshness`/bridge freshness drives ElevenLabs' source choice and wasn't audited here. The widget's relative "updated" label is covered by A6.

---

## Looked at and found sound

- `UsageService.backoffInterval`: 5 → 10 → 20 → 40 → 60 min cap is correct. A positive `Retry-After` is honoured, while 0 or missing falls back to the exponential backoff. The counter resets on 200 and on token rotation.
- `UsageService` single-flight: joining only when the token matches, and clearing by task identity, look correct.
- `ClaudeCredentialStore`: rejected-token exclusion, keeping the cache across reentrant awaits, coalescing `requestAccess` onto one dialog, version stamping (before the read, never for file tokens).
- `KeychainService`: one serial queue for the process-global interaction flag, 5 s kill timeout on `security`, stdout drained before `waitUntilExit`, status → verdict mapping.
- `ClaudeProvider` 401 → silent re-read → one retry with a newer token; `checkConnection` keeps "connected" on transient errors.
- Codex: expired-window zeroing, `limit_id` filtering, windowless events not ending the scan, session-first ordering by `window_minutes`.
- Copilot: tolerant number/string decoding, `safeInt` overflow guards, unlimited/entitlement guard before dividing, ms-vs-s reset timestamps.
- Cursor unified-plan path (plan info cached until its reset; plan-info failure is non-fatal).
- `WindowUsage.pace` clamping and zero-duration guard; `timeUntilReset` weekday vs. date choice.
- `UsageViewModel.applyFetched` reentrancy guard; `usageToKeep` dropping frozen numbers on re-auth states; `ProviderOrderSync` permutation logic; `reorderedProviderOrder`.
- `CLILocator` (login-shell search cached, misses backed off, concurrent searches merged).
- `PlanBuilder` lane/step logic and duration rounding.
- `SettingsService` usage cache round-trip (new optional fields decode from old JSON).

## Not covered (for rounds 2–3)

- `NotificationService` threshold, hysteresis and "ready again" logic, including how it handles A4's frozen-past-reset snapshots.
- `WebCompanionProvider`, `WebPoolFreshness`, `WebCompanionService`, `MacSideStateExporter`, `BridgeWireTypes`, and the bridge half of `refreshBridgeProviders`.
- Widget extension rendering/timeline (`TokenomicsWidgets/`) and whether WidgetKit reload budgets apply on macOS to an `LSUIElement` app (A6).
- `StatusItemPresenter`, `UpdaterService`, `LaunchAtLoginService`, `DemoData` fixture contents.
- Real-world shapes not checked: current Codex rollout format (resume behaviour, `window_minutes`/`resets_at` nullability in older CLI versions), Gemini CLI session format changes, Claude responses for Team/Enterprise seats (A16).
- The unit test suite was not run in this round.
