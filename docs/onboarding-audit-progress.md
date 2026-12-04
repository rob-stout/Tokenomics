# Onboarding + uninstall audit — progress

Job (Rob, 2026-12-04): audit onboarding x3 loops → fixes by Opus subagents → bug-check x3 loops. Same for uninstall.
Worktree: ~/projects/tokenomics-worktrees/onboarding-audit, branch fix/onboarding-audit (based on fix/no-permission-prompts e2c88e0).
Rules: no force-push; no merge to main / release without Rob; test build goes to /Users/Shared/Tokenomics-test.

## Phases
- [x] Audit loop 1 (state machines vs. screen copy: connectors + view model)
- [x] Audit loop 2 (external handoffs: Terminal, browser, subprocess env; real gemini/codex/npm tested)
- [x] Audit loop 3 (views: every button → action wiring) + uninstall audit
- [x] Fixes delegated to Opus subagents: ALL FOUR DONE and merged into fix/onboarding-audit by ~01:50 (full suite 756 passed, 3 skipped)
      A runner:     worktree audit-runner,     branch fix/audit-runner     (GuidedInstallRunner, OutputLineSplitter, SystemPrerequisiteDetector)
      B connectors: worktree audit-connectors, branch fix/audit-connectors (Services/Connectors/*, Models/ProviderConnector.swift)
      D DONE + merged ~01:05. uninstall:  worktree audit-uninstall,  branch fix/audit-uninstall  (UninstallService, UninstallView, UninstallWindowRoot)
      B DONE + merged into fix/onboarding-audit (c8d38c3). C views DONE + merged ~01:35 (branch fix/audit-views). Only A (runner) still running: ConnectorViewModel, ConnectorView, AwaitExternalAuthView, ConnectorContainer, Steps/*
      Agents commit locally, don't push. When each reports: merge its branch into fix/onboarding-audit (git merge, no rebase), run full suite.
      If resuming after a restart: check `git -C <worktree> log --oneline e2c88e0..HEAD` and `status` in each audit-* worktree to see what landed;
      re-brief a fresh Opus agent for anything unfinished.
- [x] Bug-check loops: all three DONE. Final head 82e4b4b, full suite 800 passed / 3 skipped / 0 failed; real-gemini cancel-before-launch re-check passed
      loop 1 DONE ~02:00: real GeminiConnector+runner+gemini CLI e2e in throwaway HOME passed (confirm step reached, 1 browser open, no CI in env, no orphans). me, seams between the four agents' work (merged diff e2c88e0..HEAD)
      loop 2 reviewers DONE ~02:25; both found real bugs. Opus fix agents RUNNING: uninstall fixes DONE + merged ~02:55; STILL RUNNING: onboarding fixes in worktree audit-connectors (branch fix/audit-connectors). When each reports: merge into fix/onboarding-audit, full suite. Original brief: two fresh Opus reviewers (onboarding, uninstall), adversarial, read-only; fixes for confirmed bugs go to an Opus fix agent
      loop 2 fixes ALL merged (head c5588d8, 792 passed).
      loop 3 IN PROGRESS: real gemini e2e on final code OK (startingSignIn → awaitingUserConfirm → awaitingOAuth, 1 browser open, cancel kills gemini).
        FOUND: cancel during performPrimaryAction's `await provider.checkConnection()` still launches gemini afterwards (missing generation check before launch).
        Opus agent fixing in worktree audit-connectors (branch fix/audit-connectors) for all connectors. When it reports: merge, full suite, build to /Users/Shared/Tokenomics-test, rewrite READ ME, push branch fix/onboarding-audit (no merge to main).
      original loop 3 brief: me, re-verify each original finding is closed + full suite + build to /Users/Shared/Tokenomics-test + rewrite the READ ME there
- [x] Fresh build to /Users/Shared/Tokenomics-test + READ ME rewritten (round 3) + branch pushed. JOB COMPLETE: nothing left for the 2 AM restart. Waiting on Rob's test + decisions; NOT merged to main.

## Findings so far (loop 1, partial)
G0 CRITICAL GuidedInstallRunner.buildEnvironment sets CI=true. Real `gemini` with CI=true prints
   "FatalAuthenticationError: Manual authorization is required but the current session is non-interactive" and exits.
   Verified: env -i HOME PATH TERM=dumb → prompt + browser opens; adding CI=true → fatal. Login commands must not get CI=true.
G1 gemini exits non-zero → phase stays .awaitingOAuth ("Waiting for you to approve in your browser") up to 10 min. Must surface failure.
G2 launchLogin sets .awaitingOAuth before the browser prompt exists → copy says browser is open when it isn't.
G3 "Reopen browser" relaunches and then asks the confirm again; should auto-answer y.
G4 skipInstall ("Already have X? Skip") re-runs the chain and lands on the same screen → button does nothing.
G5 launchLogin guard (binary not found) silently sets .none → "Sign in" button does nothing. geminiBinaryURL checks fewer paths than detector.
C1 ClaudeConnector.openTerminalWithClaude: .failed case only logs → UI moves to "waiting for login" though Terminal never opened.
C2 No way to reopen Terminal from the waiting screen (performPrimaryAction returns in .awaitingExternalAuth).
C3 advancePreview awaits openInTerminal (blocks on TCC prompt); button stays live → double tap opens 2 Terminal windows. Need in-flight guard + immediate UI state.
C4 skipInstall with no binary → bare `claude auth login` → command not found, UI waits 10 min.
C5 `claude auth login` needs Claude Code ≥ 2.1.124; older installs unhandled (verify).
C6 cancel() during install: runner events can set failedState after cancel cleared it (verify).
V1 ConnectorViewModel: .confirmingInstall / .pasteAPIKey / .openProviderSite are "waiting states" with 180s threshold →
   user reading a confirm screen or fetching an API key for 3 min gets a "detection timeout" failure.
V2 .installing with indeterminate progress times out at 180s while install still runs (brew install node can exceed).
V3 tappedConfirmInstall / tappedCancel don't refresh step → up to 1.5s where the tap looks dead.
V4 .detecting is not a waiting state → a connector stuck in detecting spins forever.
R1 runNpmInstall / runInstallProcess block the actor (readDataToEndOfFile + waitUntilExit) → cancel() can't run during installs.
R2 buildEnvironment PATH = GUI app PATH (/usr/bin:/bin:/usr/sbin:/sbin) + ~/.tokenomics-cli/bin; no /opt/homebrew/bin, no node dir.
   npm (#!/usr/bin/env node) and npm-installed CLIs would fail "env: node: No such file" when app is launched from Finder (verify).

## More findings (views; for agent C)
W1 AwaitExternalAuthView terminal art still shows a Claude chat prompt ("When your Terminal looks like this, you're signed in", Claude Code v2.1.122 / Opus 4.7),
   but the flow now runs `claude auth login`, which ends with "Login successful". Art + caption must match.
U1 ConnectorView.actionStack: during .installing/.installingDependency/.installingInTerminal the primary button reads "Installing…/Setting up…/Waiting for Terminal…"
   but is enabled and calls tappedPrimary (no-op). Should be disabled or not a button.
U2 .awaitingOAuth pill "Waiting for you to approve in your browser…" appears before any browser opens (pairs with G2).
E1 .appNotFound recovery label "Show me how" just retries. E2 detectionTimeout copy "We didn't detect a sign-in" used for every timeout.
E3 errorDetail(.permissionDenied) copy is jargon ("EACCES… per-user install path").
Codex: `codex login` under the app env prints "If your browser did not open, navigate to this URL…"; connector opens a URL only on .deviceCode. Verify browser opens exactly once.

## Uninstall findings (agent D has these)
Login-item unregister logged as error when never registered; widgets container can't be removed (protected);
prefs deleted by file while cfprefsd may rewrite; closing window during .working leaves app running from Trash;
fallback copy assumes /Applications; orphaned CLI subprocesses; brew cask still listed; NMH dir creation errors at launch.

## Owner decisions to raise with Rob (not changed)
- Gemini: provider returns .unavailable("Personal Google accounts no longer work…") as soon as oauth_creds.json appears when SettingsService.geminiPlan is nil (always nil during onboarding), so even paid Code Assist users can't connect from onboarding. Needs a plan question in the flow.
- No failure screen for uninstall; Homebrew cask footnote + stale zap list; NMH folders created for browsers that aren't installed.
- Cursor "Install Cursor" only opens cursor.com; setup-plan "Skip for now" checks the step off; stepper has no "skipped" state.
