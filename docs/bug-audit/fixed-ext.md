# Package EXT — what was fixed

Branch `fix/audit-ext` (off `fix/bug-audit` 90aefac). Extension only; no Swift touched, no
version bump, no manifest / permission / key / store-ID changes.

**Verification:** `npm run typecheck` clean. `npm test` **361 passing, 0 failing** (baseline
315; 356 before the follow-up commit 3f239c9). `node build.mjs`, `node build.mjs --store` and `node build.mjs --safari` all succeed;
all three manifests still 1.1.5 with the same permissions and 13 host permissions (`key`
only in the dev build, `background.type` dropped only for Safari).

| ID | Status | Commit | Test added | Notes |
|---|---|---|---|---|
| C1 | FIXED | 3bfb736 | `bridge.test.ts` "C1: no string sent to the bridge has fractional seconds" (walks every string in a real request) | One helper, `wire-date.ts` `toWireDate`, for envelopeSentAt, capturedAt, every resetsAt, visibility and order stamps. Works with Mac builds already shipped. Still needs Rob's one run on macOS 14/15. |
| C2 | FIXED | 0cc7369 | `bridge.test.ts` "C2: ok:false leaves lastSuccessAt unchanged…", "C2: a later ok:true clears the host error"; `popup-logic.test.ts` "bridgeBannerKind…" | Any reply that isn't `ok:true` → error status + `lastHostError`, nothing merged, no commands. Banner shows "Can't sync with the Mac app. Updating Tokenomics on your Mac may fix it." |
| CD2-1 | FIXED | 3bfb736 | "CD2-1: date-only / zone-less / RFC 1123 resetsAt is normalized…", "CD2-1: NaN / Infinity utilization drops that window, not the batch", "CD2-1: one bad snapshot does not stop the others being sent" | Bad window → dropped (bad main window → that snapshot only); bad credits / extra bars left out; non-string planLabel → `''`. |
| CD2-2 | FIXED (extension side) | 5e5f711, 3f239c9 | "CD2-2: the revoke notice asks the Mac to forget, at top level, while consent and data still exist" | `revokeConsentAndClear` first asks the SW (`REVOKE_CONSENT`, bounded to 5 s) to send one request with top-level `clearWebSnapshots: true` (no snapshots, no settings), and only then clears storage. The order lives in `storage.ts`, which can't load in node, so the test covers the request itself, not the ordering. |
| CD2-4 | FIXED (extension side) | 0cc7369 | "CD2-4: request schemaVersion never exceeds the version the Mac last reported", "CD2-4: an ok:false reply still records the schema the host speaks" | Request schemaVersion = min(ours, Mac's last reported). Only safe while new fields stay optional (comment in `bridge.ts`). 3f239c9 adds a comment at `BRIDGE_SCHEMA_VERSION`: bump only for changes an older host can't decode. |
| C5 | FIXED | 3bfb736 | "C5: same-second stamps — the local value wins the tie"; `options-logic.test.ts` stamp is whole-second | Visibility stamped in whole seconds; stamps compared with `Date.parse`, local wins ties (also for native snapshots' capturedAt). |
| C6 | FIXED | 82d02c2 | "C6: a send requested while one is in flight triggers one follow-up carrying the new snapshot"; single-flight test updated to "one send plus exactly one follow-up" | Callers arriving mid-send share one follow-up send. |
| M3-3 | FIXED | 82d02c2 | "M3-3: visibility saved during an in-flight send survives the reply" | Reply merged into the visibility re-read after the round trip. |
| D3 | FIXED | 5e5f711 | `content/consent-gate.test.ts` (gate starts closed; only GO opens; STOP closes; tag filtering) | MAIN scripts (gemini-main, leonardo-main) wait for GO from their ISOLATED relay (`consent-relay.ts`), with a READY handshake for injection order. ChatGPT patch injected only after consent; site-activity pings need consent. Manual check still worth doing: no `batchexecute?rpcids=jSf9Qc` on gemini.google.com before consent. |
| D8 (+ heartbeat refill) | FIXED | 5e5f711 | "D8: without consent the heartbeat sends no data and stores nothing from the reply", "D8: consent withdrawn while the Mac is answering → the reply is not stored" | Bridge without consent = bare ping, stores nothing. As first shipped, the "withdrawn while the Mac is answering" check ran once, before 4-6 awaited writes, and the revoke notice wasn't ordered against an in-flight send. Fixed in review finding R4 (`fixed-review.md`): the revoke waits for the in-flight send and every write in `doSend` re-checks consent. Every provider-data write goes through `storage.ts` `setProviderData` (re-checks consent); every SW reader re-checks consent at the fetch. SW clears the badge when consent is removed (no node test: `background.ts` can't load in node). |
| D9 | FIXED | b5a6f55 | `poll-gate.test.ts` "D9: an activity poll is skipped while backed off…" | New `activity` trigger respects backoff; only the Refresh button bypasses. ChatGPT still has no backoff (out of scope). |
| D12 | FIXED | 42909c0 (Suno, ElevenLabs), 5e5f711 (Gemini) | none — needs a real back/forward navigation | Timers cleared only when `pagehide` is not `persisted`. |
| D1 | FIXED | 042b9bd | `popup-logic.test.ts` "D1: provider with unauthenticated auth shows the sign-in state…"; `badge.test.ts` "D1: a signed-out provider is left out of the badge"; `chatgpt-exact.test.ts` two D1 tests | Popup shows "You're signed out of <site>, or your session expired…"; badge skips it. ChatGPT: a 200 session with no token (the repo's existing "signed out" case) is now an AuthError → `chatgptAuth`. |
| D2 | FIXED | 042b9bd | `badge.test.ts` "D2: a window that reset since its reading counts as 0%", "D2: utilization reads as 0 after resetsAt…" | Popup bar empty + "Resetting now"; badge 0; badge re-evaluated every minute. Applies to native bars too. |
| D5 | FIXED | 042b9bd | `badge.test.ts` "D5: a hidden provider is left out of the badge" | Badge also re-runs on `providerVisibility` and auth-key changes. |
| D10 | FIXED | 24a4564 | `midjourney.test.ts` "D10: plan_start on the 31st resets on the last day of a shorter month" | Uses `nextMonthlyReset`. |
| D11 | FIXED | dcf332c | none (needs interleaved storage round trips; `storage.ts` can't load in node) | Per-provider keys `grokPlanCache` / `perplexityPlanCache`; old shared map read as a fallback. |
| X3-1 | FIXED | e91233d | grok / elevenlabs / leonardo / midjourney / suno tests "X3-1: … throws ShapeError" (+ "a real row still maps", "a free plan … still reads") | `ShapeError` thrown at the fetch layer when the field the reading is built from is missing (Grok `totalQueries > 0`, ElevenLabs `character_limit`, Midjourney `userData`, Leonardo `user_details[0]`, Suno credit numbers — dropped in the SW). Poller keeps the previous reading. Pure mappers unchanged. |
| X3-3 | PARTIAL | 24a4564 | "X3-3: plan_start in seconds gives the same reset as in milliseconds" | Done: seconds-vs-ms normalisation for the reset fields (right either way). Skipped (NEEDS-LIVE-CHECK): the meaning of `period_credits` (one formula) and dropping the `updated + 30d` fallback — needs a subscribed account's response. |
| X3-4 | FIXED | e91233d | none — needs a `background.ts` harness (polyfill can't load in node) | On AuthError the captured ElevenLabs token / captured Leonardo credentials are deleted (API keys kept); the next alarm then skips. |
| X3-5 | FIXED | a9bf78c | `popup-logic.test.ts` "X3-5: refresh notice names the providers that failed…" | `Promise.allSettled`; footer shows "Couldn't refresh Udio, Grok" / "Rate-limited until 14:05" for 8 s. |
| C3 (extension side, follow-up) | FIXED | 3f239c9 | `bridge.test.ts` "C3: macAppRunning from the reply is stored; an older host without it leaves null"; `popup-logic.test.ts` "C3: banner says the Mac app is not running only when the host says so", "C3: native snapshots are hidden while the Mac app is not running" | `macAppRunning: false` → banner "Mac app isn't running. Open Tokenomics on your Mac to sync." and no native readings in the popup. Field absent → unchanged. |
| C4 (extension side, follow-up) | FIXED | 3f239c9 | "C4: a native snapshot missing from an ok reply is removed", "C4: a reply with no nativeSnapshots field (old host) keeps the stored map", "C4: within one reply the newer capturedAt wins…" (replaces the old "older snapshot does not overwrite" test) | Each ok reply's `nativeSnapshots` replaces the stored map; field absent → kept; ok:false → untouched. |
| X3-9 | FIXED | d583d0d | none (comments) | `build.mjs` comments now match Safari 16.4 / 18 behaviour; build output unchanged. |

Also covered: **D6** (not in the EXT list, NEEDS-LIVE-CHECK) — the defensive half is in
e91233d: a GraphQL `errors` array that looks like an auth failure (`jwt`, `access-denied`,
`unauthorized`, `invalid-headers`) → AuthError, any other `errors` or a missing row →
ShapeError, so "0 tokens left" and the bogus renewal anchor can't happen whichever status
Leonardo returns. Tests in `leonardo.test.ts` ("D6: …").

Counts: 21 FIXED, 1 PARTIAL (X3-3), 0 SKIPPED of the 22 IDs listed for EXT (CD2-2 and
CD2-4 are fixed on the extension side only, as assigned), plus the C3 and C4 extension
halves added in the follow-up.

## Left alone on purpose

- D4 / X3-7 (Safari 17 and `world: MAIN`), X3-2 (Safari site access): owner decisions.
- D7 (ChatGPT inline-script injection vs CSP): NEEDS-LIVE-CHECK, not in this package. The
  injection now waits for consent, which also stops the pre-consent CSP report.

## Needs a matching Mac-side change

1. **CD2-2:** the Mac side (MACBRIDGE) accepts top-level `clearWebSnapshots: true`, which
   is where the extension sends it. Older hosts ignore the field.
2. **C1:** the extension now sends whole seconds, so shipped Macs work; the Swift decoder
   should still accept fractional seconds (MACBRIDGE package).
3. **CD2-4:** the extension now sends `min(own, lastBridgeSchemaVersion)`; the host should
   keep reporting its real `bridgeSchemaVersion` in error frames (it does today: 1).
4. Without consent the extension still sends a bare ping (empty `snapshots`, **no
   `settings`**). `settings` is optional in `BridgeWireTypes.swift`, so this decodes; the
   Mac's onboarding "connected" check keeps working off it.
