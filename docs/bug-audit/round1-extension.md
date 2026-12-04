# Bug audit, round 1 — area D: browser extension

Scope: `extension/` (manifest, build.mjs, service worker, readers, content scripts, storage, popup, options, consent) plus the Safari wrapper targets. Branch `fix/bug-audit`, read-only.

**Test run:** I could not run `npm test` or `npm run typecheck` because `extension/node_modules` is missing in this worktree, and I did not install it. The date and mapping maths in D6 and D10 were checked with throwaway scripts in the scratchpad (`audit-d/mj.mjs`). Everything else is from reading the code, a live `curl -I` of chatgpt.com's public CSP header (D7), and vendor or compat docs (D4).

Severity counts: 0 critical, 1 high, 5 medium, 6 low.

---

## D1 — high — Chrome / Edge / Safari — Being signed out or holding an expired credential never reaches the UI. Old numbers stay on screen and in the badge indefinitely

- **Where:** `src/background.ts:380-383` (same pattern at 422, 474, 509, 549, 585, 641). Every `set*Auth('unauthenticated')` is written. Nothing reads `get*Auth` (grep: the only reference is the type in `snapshot.ts:58`). The popup chooses what to show only from whether a snapshot exists (`src/popup/popup.tsx:428-475`, `popup-logic.ts:139-146`). `updateBadge` (`background.ts:747-791`) uses every stored snapshot.
- **What's wrong:** A reader that hits 401/403 keeps the last good snapshot. The tab keeps showing those bars and plan, and Smart mode keeps showing them as a badge percentage. The only hint is "Updated 9h ago" in the footer. The `SIGN_IN` empty state ("sign in to claude.ai") only appears when no snapshot was ever stored.
- **Scenarios:**
  - (a) The user signs out of claude.ai, or the session expires. The popup and badge show "Claude 87%" with a 5-hour countdown that has passed ("Resetting now") for days.
  - (b) **ElevenLabs without an API key.** The Firebase token lives about 1 hour (`elevenlabs.ts` header) and is only refreshed while an elevenlabs.io tab is open (`content/elevenlabs-grab.ts:141-144`). About an hour after the user closes the tab, every 10-minute poll 401s. The reading freezes, but it still looks current and nothing asks the user to revisit the site. This is the normal state for most ElevenLabs users, not an edge case.
  - (c) **ChatGPT.** When signed out, `fetchSessionAccessToken` returns null and the plan re-detects as `unknown`, so `recomputeChatGPTSnapshot` returns early (`background.ts:715-717`). The last exact snapshot is kept for good.
- **Confidence:** high (read only; the grep shows the auth keys are never read).
- **Fix:** In the popup and in `updateBadge`, treat a provider whose `*Auth` is `unauthenticated` as having no data: show the sign-in empty state and leave it out of the badge. Optionally also clear the snapshot when the AuthError is recorded. (Whether the Mac side keeps showing the last bridged snapshot belongs to the bridge auditor.)

## D2 — medium — all builds — Gemini and Suno readings that come from a content script keep showing old usage after their window has reset

- **Where:** `src/snapshot.ts:75-87` (`formatTimeUntilReset` returns "Resetting now" but nothing zeroes `utilization`). `src/popup/popup.tsx:89-110`. `background.ts:747-791` (badge).
- **What's wrong:** Gemini (`content/gemini-main.ts`) and Suno (`content/suno-watch.ts`) only refresh while a tab for that site is open. Once the stored window's `resetsAt` has passed, the popup still draws the old fill with the label "Resetting now", and the badge still uses the old percentage.
- **Scenario:** The user maxes out Gemini's 5-hour window (100%) and closes the tab. Two days later the toolbar badge still says "100%" and the Gemini tab shows a full bar labelled "Resetting now", although the user has a full allowance.
- **Confidence:** high (read only).
- **Fix:** When reading a snapshot (popup, badge, and ideally bridge), treat a window whose `resetsAt` is in the past as 0% used, or mark it "stale – open gemini.google.com".

## D3 — medium — all builds — The Gemini usage request runs before consent and after "Stop reading and delete my data"

- **Where:** `src/content/gemini-main.ts:150-217` (MAIN world, so it has no access to extension storage and cannot check consent). Consent is checked only in the relay, `content/gemini-watch.ts:36`.
- **What's wrong:** On every gemini.google.com page load, every 5 minutes, and after every prompt, the MAIN-world script replays the `jSf9Qc` batchexecute RPC with the user's session and parses the result. This happens whether or not the user has agreed. The result is only dropped afterwards, in the relay. The consent screen and options copy say nothing is read until the user agrees, and that "Stopping turns off all reading" (`options.tsx`, "Your data"). `storage.ts:82-83` cites the Chrome Web Store User Data policy as the reason for the gate.
- **Scenario:** A user who never agreed, or who pressed "Stop reading and delete my data", opens Gemini. The extension still makes the authenticated usage call from their session every 5 minutes. No data leaves the page, but the read happens.
- **Confidence:** high (read only).
- **Fix:** Have `gemini-watch.ts` (ISOLATED, which can check consent) post a "go" message to the MAIN script only once consent is confirmed. The MAIN script waits for that before its first fetch. The same pattern would also gate the Leonardo fetch hook (`leonardo-main.ts`), which only observes but still runs before consent.

## D4 — medium — Safari 17 only — `world: "MAIN"` needs Safari 18, but the app can be installed on macOS 14 with Safari 17, where Gemini can never read

- **Where:** `src/manifest.json` (gemini-main / leonardo-main entries). `build.mjs:98-104` says Safari "ignores [world: MAIN] harmlessly". `project.yml:250-251` and `:307` set `deploymentTarget macOS 14.0` for TokenomicsSafari and its extension.
- **What's wrong:** MDN browser-compat-data lists `content_scripts.world` as supported from **Safari 18** ([BCD content_scripts.json](https://raw.githubusercontent.com/mdn/browser-compat-data/main/webextensions/manifest/content_scripts.json)). On Safari 17 the key is ignored, so `gemini-main.js` runs in the ISOLATED world:
  - `window.WIZ_global_data` is a page global that the isolated world can't see, so `startWhenReady` gives up after 20 seconds and Gemini never reports anything.
  - `leonardo-main.js` patches the isolated world's `fetch`, not the page's, so token capture silently does nothing. Leonardo still works through `fetchLeonardoSessionCredentials`.
- **Scenario:** A user on macOS 14 who hasn't updated Safari past 17.x installs "Tokenomics for Safari". The Gemini tab stays on the sign-in empty state forever, even while they use Gemini.
- **Confidence:** medium. The compat data comes from MDN BCD; I have not tested on Safari 17. Safari 18 can be installed on macOS 14, so this only hits people who haven't updated Safari.
- **Fix:** Either raise the Safari targets' deployment target or minimum Safari version, or say "Gemini needs Safari 18" in the popup when `gemini-main` never reports. Correct the build.mjs comment either way.

## D5 — medium — all builds — The toolbar badge counts providers the user has hidden

- **Where:** `src/background.ts:747-791`. `updateBadge` never reads `providerVisibility`. `storage.onChanged` (`background.ts:181-187`) recomputes the badge only on a `pinnedProvider` change, not on a visibility change.
- **What's wrong:** In Smart mode the badge shows the highest percentage across all stored snapshots, including providers the user switched off in Settings (or that the Mac app synced as hidden).
- **Scenario:** The user hides Midjourney, which sits at 95%, because they don't care about it. The badge still reads "95%", and none of the visible tabs is near 95%.
- **Confidence:** high (read only).
- **Fix:** Filter `live` by `providerVisibility[id]?.enabled !== false` in `updateBadge`, and also call `updateBadge` when `providerVisibility` changes.

## D6 — medium (needs one live check) — all builds — The Leonardo fallback path can show "0 tokens left" as a fresh reading and set a false renewal date

- **Where:**
  - `src/background.ts:620-633` falls back to stored captured credentials when `get-session` returns null, for example when signed out.
  - `src/leonardo.ts:164-167` returns `null` when `data.user_details` is missing or empty, and ignores a GraphQL `errors[]`.
  - `leonardo.ts:289-323` maps `null` to "0 tokens left", 0%, plan "Leonardo".
  - `background.ts:631` feeds that 0 balance into `trackRenewal`.
- **What's wrong:** The captured Auth0 token and sub are stored for good (`storage.ts:417-422`) and never cleared when they stop working. The query is Hasura-style (`user_details(where: {cognitoId: {_eq: $sub}})`), and Hasura answers an expired or invalid JWT with **HTTP 200 and an `errors` array**, not a 401. So the request "succeeds" with no rows.
  - **Result 1:** Auth is marked `authenticated` and the popup shows "0 tokens left" as current.
  - **Result 2 (scratch script confirmed):** when the user signs back in and the real balance (for example 8,000) returns, `trackRenewal` sees a rise from 0 that is larger than the 150 daily top-up with no purchase. It records "now" as the renewal anchor, so the popup then shows a made-up "resets in 30d" countdown.
- **Confidence:**
  - The null → "0 tokens left" mapping and the renewal-anchor maths: high, confirmed with a scratch script.
  - Leonardo returning 200 + `errors` for an expired token: a likely guess based on Hasura's documented behaviour, not seen live.
- **Fix:**
  - Treat `errors[]`, or a missing `user_details[0]`, as an AuthError (and delete the stored captured credentials) instead of mapping it to zero.
  - Never call `trackRenewal` with a balance from a reading that had no data.

## D7 — low/medium — Chrome / Edge (Safari likely too) — The ChatGPT message counter's injected inline script is blocked by chatgpt.com's CSP

- **Where:** `src/content/chatgpt-watch.ts:23-29,96` (creates a `<script>` element with `textContent`).
- **What's wrong:** chatgpt.com currently sends an enforced `content-security-policy` with `script-src 'nonce-…' 'self' 'sha256-…' …` and no `'unsafe-inline'`. I checked this live today with `curl -I https://chatgpt.com/`. An inline `<script>` that a content script inserts into the DOM runs in the page's main world and is subject to the page's CSP ([Chromium extensions group thread](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/ib-hi7hPdW8), [Chrome content scripts doc](https://developer.chrome.com/docs/extensions/mv3/content_scripts?authuser=1)). So the fetch patch never installs and `CHATGPT_MESSAGE` never fires.
- **Effects:**
  - **Fallback estimate is wrong:** when the exact reading is unavailable, a Plus or Team user sees "0 of 160 msgs" however much they chat.
  - **Visible to OpenAI:** each page load produces a CSP violation that chatgpt.com reports to its `report-uri`, which tells OpenAI the extension is installed.
  - **Over-counting if it ever runs:** the patch's `url.includes('/backend-api/conversation')` would also count the page's own `conversation/init` POSTs as messages.
- **Confidence:** medium. The CSP header is verified. That the injection is blocked is inferred from documented Chromium behaviour; I did not reproduce it in a browser. This contradicts a past note that chatgpt.com doesn't block injection, which may have been true when that note was written.
- **Fix:** Declare the patch as a manifest `world: "MAIN"` content script, as Gemini and Leonardo already do, or drop the counter if the exact path is considered enough. Tighten the URL match to the conversation endpoint itself.

## D8 — low — all builds — "Stop reading and delete my data" leaves the badge, and a poll already running can write data back

- **Where:** `src/storage.ts:104-106` (`storage.local.clear()` only). `options/options.tsx:725-728`. `background.ts:181-187`.
- **What's wrong:**
  - **Badge:** the badge is only cleared if `pinnedProvider` happened to exist, because that is the only key whose change triggers `updateBadge`. Otherwise "87%" stays on the toolbar after the user deletes everything.
  - **Write-back race:** a poll already in flight when the user clicks Stop (alarm, `SITE_ACTIVITY`, or refresh) finishes after the clear and writes its snapshot back. The consent check runs only before the fetch, not before the `set*`.
- **Confidence:** high for the badge; the race window is short (one fetch).
- **Fix:** Have the SW react to `consent` being removed in `storage.onChanged` by clearing the badge, and re-check `hasConsent()` before every write. (The bridge heartbeat, which runs without consent, may also repopulate `nativeSnapshots`/`bridgeState` after the clear; that's for the bridge auditor.)

## D9 — low — all builds — Site activity and manual refresh ignore the 429 backoff

- **Where:** `src/background.ts:239-252` (`SITE_ACTIVITY` → `poll*('manual')`). `content/after-activity.ts:8` (3 calls per send: +5 s, +30 s, +90 s). The `manual` bypass is at `background.ts:366` and its siblings. In the refresh handler at `background.ts:319-322`, the backoff short-circuit only applies when all 7 providers are backed off.
- **What's wrong:** After claude.ai (or Grok, Perplexity, Midjourney, Udio) returns 429, every message the user sends triggers 3 more usage calls that skip the backoff. Each new 429 doubles `nextDelayMs`, up to the 1-hour cap. ChatGPT has no backoff at all, and each send leads to about 4 `recomputeChatGPTSnapshot` runs (session + wham + conversation/init).
- **Scenario:** A heavy Claude user who is rate-limited keeps chatting. The extension keeps hitting `/usage` about 3 times per message, which prolongs the limit, and the reading stays stale.
- **Confidence:** high (read only).
- **Fix:** Use a separate `'activity'` trigger that respects an active backoff. Only the user's explicit refresh button should bypass it.

## D10 — low — all builds — The Midjourney reset date is wrong for plans that started on the 29th–31st

- **Where:** `src/midjourney.ts:209-216`.
- **What's wrong:** `setUTCMonth(+n)` overflows. With `plan_start` = Jan 31 the next reset comes out as **Mar 3** instead of Feb 28; with Aug 31 it comes out as Oct 1 instead of Sep 30. Confirmed with a scratch script. The frozen "resets in Nd" sublabel and the pace marker are off by up to 3 days. `snapshot.ts:nextMonthlyReset` already does this correctly.
- **Confidence:** high (reproduced).
- **Fix:** Reuse `nextMonthlyReset(plan_start, now)`.

## D11 — low — all builds — Grok and Perplexity polls overwrite each other's plan cache

- **Where:** `src/storage.ts:353-358` (`setPlanCache` reads `planCache`, merges and writes it back, with no lock). Grok and Perplexity alarms share a 5-minute period and are created together (`background.ts:352-353`), so they fire together. The refresh button also runs both at once.
- **What's wrong:** When the two run at the same time, one can write back the other's old entry. In practice the cost is an extra plan lookup on the next poll, and a briefly wrong plan label if the plan had just changed.
- **Confidence:** medium (read only; timing-dependent).
- **Fix:** Store each provider's plan cache under its own key, as the backoffs already are.

## D12 — low — all builds — Polling stops for good after the page is restored from the back/forward cache

- **Where:** `src/content/gemini-main.ts:217`, `suno-watch.ts:92-99`, `elevenlabs-grab.ts:144`. Each clears its interval on `pagehide` (once). Gemini and Suno also set a guard flag on `window` so they never set up again.
- **What's wrong:** `pagehide` also fires when the page goes into the back/forward cache. If the user then returns with Back, `pageshow` (persisted) restores the page without re-running the scripts, so the 5-, 4- and 10-minute refreshes never resume in that tab. Gemini and Suno still refresh after activity; ElevenLabs keeps capturing tokens only through the PerformanceObserver.
- **Confidence:** medium (read only; standard bfcache behaviour).
- **Fix:** Clear the timers on `pagehide` only when `event.persisted` is false, or restart them on `pageshow` when `persisted` is true.

---

## Looked at and found sound

- Service-worker listeners (`onInstalled`, `onStartup`, `alarms.onAlarm`, `onMessage`, `storage.onChanged`) are all registered synchronously at the top level. No state that must survive the worker sleeping lives in module variables in `background.ts`; backoffs, caps and plan caches are all in `storage.local`.
- Alarms are created on install, on update and on startup, and Chrome keeps alarms across restarts. All periods are at least 1 minute.
- Every SW poll and message checks consent first, except the bridge heartbeat, which carries no user data. The ISOLATED relays (`chatgpt-watch`, `gemini-watch`, `leonardo-watch`) and `elevenlabs-grab` / `suno-watch` check consent before anything leaves the page.
- The relays accept only messages with `event.source === window` and the right tag. The SW accepts a fixed set of message kinds. A page could forge counts or snapshots only for its own site (no cross-site escalation).
- Suno never stores or sends the Clerk JWT, and `pickBilling` allowlists the fields it keeps. API keys are verified before they're stored, and saving a key deletes the captured site token.
- Shipped builds drop `console.log` and `console.debug` (`build.mjs:43-48`), so raw payloads and the Leonardo `user_details` log don't reach users.
- Version numbers agree: manifest 1.1.5 = package.json 1.1.5 = Safari targets `CFBundleShortVersionString` 1.1.5 (build 5). `--store` drops `key`. `--safari` drops `key` and `background.type`, and builds background as a classic IIFE. The Safari appex bundles every dist folder the manifest references (manifest, background.js, content/, popup/, options/, icons/).
- Claude reader: org picking skips API-only orgs, an org that 403s is cleared from cache, money-shaped `limits[]` entries are filtered out, and the Ultra (weekly-only) case is handled.
- Perplexity: re-detects the plan when the counts contradict the cached plan, and resets the learned caps when the plan changes. Grok: refuses to show a made-up 0% when the paid pool can't be decoded.
- Udio daily window rolls correctly. ElevenLabs reset dates in the past roll forward by calendar month.
- Popup ordering, visibility filtering, company grouping, and falling back to another tab when the selected one is hidden.

## Not covered (dig in later rounds)

- **Safari runtime behaviour, which needs a device:**
  - whether SW `fetch(..., {credentials:'include'})` to claude.ai, grok.com etc. sends cookies under Safari's third-party-cookie and ITP rules;
  - what the readers do before the user grants per-site access (I'd expect a CORS TypeError, which would show as a generic error rather than "sign in");
  - `storage.local` quota.
- **Edge-specific:** nothing found in code. The store zip is named `tokenomics-chrome-*.zip` and is used for both stores; I did not check the store listings or IDs.
- **Real response shapes:** no fixtures exist for Claude, ChatGPT, Grok, Perplexity, Midjourney or Leonardo, so I couldn't test the readers against them. Unchecked as a result:
  - Midjourney: whether `plans[]` lists separate monthly and yearly entries under one `key`. If so, `planAllocation` may pick the yearly size and under-report usage about 12×. Guess.
  - Grok: what `/rest/rate-limits` returns when signed out. If it is HTTP 200 with an empty body, the popup would show "0 of 0 left" at 0%. Guess.
- `npm test` / `npm run typecheck`: not run (no `node_modules`).
- `bridge.ts`, `bridge-types.ts` and the native host: other auditor. Seen in passing: the options page calls the debounced `scheduleBridgeSend` from a page that may close before the debounce fires, and the heartbeat runs without consent (see D8).
- Options-page component internals beyond consent, API keys and plan radio (`ProviderVisibilitySection` drag code, `GroupByCompanySection`). Popup drag-reorder edge cases with hidden tabs were checked only at the logic level.
