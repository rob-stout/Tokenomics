# Bug audit: app, bridge, extension (Chrome, Edge, Safari)

Job (Rob, 2026-12-04): three rounds of bug audit over the Mac app, the bridge and the
browser extension (Chrome, Edge, Safari builds); log the needed fixes; Opus subagents fix
them; then check their work.

Worktree: ~/projects/tokenomics-worktrees/bug-audit, branch fix/bug-audit
(off fix/onboarding-audit f5745b2, which contains main 146f20f).
Rules: no force-push; no merge to main / release / store upload without Rob; never run the
real uninstall; no launching the installed app; no calls to real provider accounts.
Out of scope (audited 2026-12-04 already): onboarding connectors, GuidedInstallRunner,
uninstall. See docs/onboarding-audit-progress.md.

## Phases
- [x] Round 1: four Opus auditors, one per area (read-only). Findings in round1-*.md
      A app-data:  providers, polling, rate limiting, credentials, usage math
      B app-ui:    popover, settings, menu bar rings, notifications, widgets, updater
      C bridge:    TokenomicsBridge NMH host, NMHManifestInstaller, MacSideStateExporter,
                   WebCompanion*, extension bridge.ts, Safari app-group handler
      D extension: background.ts, readers, content scripts, popup/options, storage,
                   manifest + build.mjs variants (Chrome, Edge, Safari), Safari wrapper app
- [x] Round 2: adversarial verification of round-1 findings (drop false positives) + a
      second pass on the seams between areas
- [x] Round 3: third pass on whatever rounds 1-2 covered thinnest; final fix list in fixes.md
- [x] Fixes by Opus subagents (one branch per area, merged into fix/bug-audit, full suites)
- [x] Check the fixes: independent review of the merged diff + all test suites
- [x] Report to Rob. NOT merged to main.

## Log
- R1 D extension DONE: 12 findings (0 crit, 1 high, 5 med, 6 low) in round1-extension.md. node_modules was missing so tests/typecheck were not run by the auditor; installing now for later rounds.
- Extension baseline in this worktree: npm ci done, typecheck clean, 315 tests pass / 0 fail (v1.1.5).
- R1 C bridge DONE: 9 findings (2 high, 2 med, 5 low) in round1-bridge.md. C1 (ms dates vs .iso8601 on macOS 14) is a guess needing a macOS 14 run; works on this Mac's macOS.
- R1 A app-data DONE: 16 findings (1 high, 7 med, 8 low) in round1-app-data.md.
- R1 B app-ui DONE: 14 findings (1 high, 6 med, 7 low) in round1-app-ui.md. Auditor warns the unit-test host reads the owner's real com.robstout.tokenomics defaults (verify in round 2).
- Round 1 total: 51 findings, 5 high, 0 critical. Round 2 (3 Opus verifiers) launched.
- R2 B app-ui DONE (round2-app-ui.md): 12 confirmed, 2 need live check; 7 new (2 med, 5 low). B1 confetti CPU spin reproduced (high).
  URGENT B2-1: unit tests run inside the real app and write the owner's real com.robstout.tokenomics defaults (pin -> Codex, Text Size -> Compact, providerVisibility erased). Fix agent launched first, ahead of the fix phase: worktree test-isolation, branch fix/test-isolation. Until merged, avoid running the Swift suite.
- R2 A app-data DONE (round2-app-data.md): 14 confirmed, 0 refuted, 2 need live check (A11 Cursor 401/403; A16 Ultra five_hour:null, high if real); A1 down to medium; 7 new (4 med incl. tests, 3 low). Note: this verifier ran the full Swift suite (800 pass) before the test-isolation fix landed.
- R2 C+D bridge/extension DONE (round2-bridge-extension.md): 19 confirmed, 2 need live check (D6, D7); C1 raised to CRITICAL (ms dates rejected by .iso8601 on macOS 14/15, from swift-foundation source; not run on those OSes); D1 down to medium; 6 new (3 med, 3 low). Edge store still serving 1.1.2 (CD2-3).
- Round 3 launched: two Opus auditors (round3-mac.md, round3-extension.md): second opinion on round-2 new findings + C1, three-build comparison, remaining gaps. After they report: consolidate fixes.md into work packages, then fix agents.
- FIX B2-1 test isolation DONE + merged (659ae4c): unit-test host no longer launches the live app or touches real settings, Sparkle, notifications, widgets, bridge files, login item, Keychain/gh. 805 passed, 3 skipped, 0 failed (3 runs). Real prefs file identical before/after the final run. Swift suite is safe to run again from fix/bug-audit onward.
  Leftovers for Rob: 2079 stale PendingUpdateStoreTests-*.plist files in ~/Library/Preferences (not deleted); 3 old debug copies of Tokenomics still running from Xcode DerivedData (PIDs 2078, 4530, 7667, started Dec 3 evening) alongside the installed app.
- R3 Mac DONE (round3-mac.md): 11/13 round-2 new findings confirmed, 2 need live check; 6 new (2 med: M3-1 exporter only wired on first popover open, M3-2 Disconnect no-op for Runway/Stability; 4 low). Visibility sync, Cursor sqlite, file watching, widget extremes found sound.
- R3 extension DONE (round3-extension.md): all 7 challenged items upheld; C1 stays CRITICAL for macOS 14/15 (proven by source + Apple docs, not run on those OSes); 9 new (2 med X3-1 malformed 200 -> 0% reading, X3-2 Safari site access; 1 low-med; 5 low; 1 info). Shipped 1.1.5 Chrome/Edge/Safari packages match source.
- All three audit rounds complete. Fix list in fixes.md; four Opus fix agents launched (ext, mac-bridge, mac-data, mac-ui).
- FIX EXT DONE + merged: 21 fixed, 1 partial (X3-3) of 22; extension tests 356 pass / 0 fail, typecheck clean, three builds OK (agent). Needs Mac side: clearWebSnapshots:true handling (CD2-2). Consent gating (5e5f711) needs a live check in a throwaway Chromium profile.
- FIX MACBRIDGE reported (not merged yet; resumed to align CD2-2 wire field): 8 fixed, 2 partial (C4, CD2-5), 2 skipped (CD2-6, C8) of 12; Swift suite 834 pass / 3 skip / 0 fail; bridge + Safari targets build. EXT agent resumed for macAppRunning (C3) and replace-not-merge nativeSnapshots (C4). MACDATA needs: UsageViewModel calls exporter.clearNativeSnapshot on sign-out/disconnect/hide (C4). MACUI needs: clear heartbeat in applicationWillTerminate (C3). Owner review: new Firefox copy + 'Open Edge Add-ons' label (X3-6); Arc manifest path needs live check.
- FIX MACUI DONE + merged: 13 fixed, 6 partial, 3 skipped; agent's suite 838 pass / 3 skip / 0 fail; widgets target builds. Owner review list (12 visible changes) in fixed-macui.md. B2-3 handed to MACDATA (pushToWidgets).
- FIX MACBRIDGE merged (follow-up d96098f: wire-shape tests; agent's suite 838/3/0). No conflicts with MACUI.
- EXT follow-up merged (3f239c9): macAppRunning honoured, nativeSnapshots replaced not merged, clearWebSnapshots sent before local clear. Extension tests 361 pass / 0 fail after merge. Waiting on MACDATA; then full Swift suite on merged branch + independent review.
- FIX MACDATA DONE + merged: 24 fixed, 3 skipped (A11 live check; A15, A2-6 owner); agent's suite 926 pass / 3 skip / 0 fail. Views still need: refreshProblemNote (A2-3), unavailableReason branch (A2-2), Disconnect -> viewModel.disconnect (M3-2), heartbeat clear on quit (C3): UI agent resumed for these.
- MACUI follow-up merged (view side of A2-3, A2-2, M3-2; C3 markStopped on quit): agent's suite 930 pass / 3 skip / 0 fail.
- feat/uninstall-checkoff merged into fix/bug-audit (no conflicts) so one branch holds everything.
- CHECK phase started: full Swift suite running on the combined branch; independent Opus review writing review-final.md. Known gap to confirm: heartbeat can recreate the Bridge folder during uninstall.
- CHECK: full Swift suite on the combined branch: 940 passed, 3 skipped, 0 failed (943), after two test-only fixes by me (AccessoryPolicyTests merge mismatch; NotificationServiceTests delivery-order flake, 30x clean). Extension: 361 pass. Waiting on review-final.md.
- REVIEW DONE (review-final.md): 1 must-fix (R1 Safari-only / post-uninstall users get permanent 'Mac app isn't running'), 6 should-fix (R2 widget writes still not skipped, R3 extension zeroes windows the Mac keeps, R4 delete-my-data vs in-flight send, R5 cask zap list, R6 uninstall shutdown of exporter/polling, R7 stale fetch overwrite), 7 owner notes, 4 untrue claims in fixed-*.md. Wire format, consent handshake, alert persistence, check-off pacing, test isolation found sound. Opus fix agent launched: worktree audit-review-fixes, branch fix/audit-review-fixes.
- REVIEW FIXES merged (4fcfa15): R1-R7 + ordered notification delivery fixed; four untrue claims in fixed-*.md corrected (fixed-review.md).
- FINAL on fix/bug-audit @ 4fcfa15: Swift 956 passed, 3 skipped, 0 failed (959); extension 372 passed, 0 failed, typecheck clean. Run by the coordinator after the last merge.
- JOB COMPLETE. Branch holds: onboarding audit, uninstall check-off, test isolation, four fix packages, review fixes. NOT merged to main, NOT pushed, nothing released or uploaded.
  Not verified by anyone: any run in a real browser, against the real Mac app, a real uninstall, or on macOS 14/15.
  Open for Rob: Safari 17 fallback (D4/X3-7); macOS 14 VM test for C1; Edge Add-ons still on 1.1.2; dev extension ID in production (C8); Smart-mode ranking (A15); copy review (fixed-macui.md owner list, X3-6 labels, 'Mac app isn't running' banner); tap repo cask needs the 8 zap lines; live checks listed in round3-*.md and fixed-*.md; app dragged to Trash still shows 'Mac app isn't running'.
