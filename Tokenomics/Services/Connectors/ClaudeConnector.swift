import Foundation
import AppKit
import os

/// Guided connector for Anthropic's Claude Code.
///
/// Flow (Pattern B — "we start it, you finish it"):
///   1. `.detecting` — checks for the `claude` binary.
///   2. If `claude` missing: `.confirmingInstall` → install via Anthropic's
///      native installer (`curl -fsSL https://claude.ai/install.sh | bash`).
///      No Homebrew and no admin prompt — it installs under `$HOME`.
///   3. `.previewingSignIn` (Window 3) — numbered checklist of the sign-in, "Open Terminal" CTA.
///   4. When user taps "Open Terminal": shows "Opening Terminal…" while macOS may ask
///      for permission, launches Terminal with `claude auth login` via AppleScript and
///      transitions to `.awaitingExternalAuth` (Window 5), which can open Terminal again.
///   5. Polling loop re-calls `currentStep()` every 1.5s. When `ClaudeProvider`
///      reports `.connected`, the flow ends.
///
/// **Why `claude auth login`, not `claude`:** a full Claude Code session runs
/// first-run setup (pick a folder, trust it, index it), which makes macOS ask the
/// user about Music, Photos, Documents and cloud drives. Signing in is all we need,
/// and `auth login` does only that, then exits.
///
/// **Policy note:** Anthropic's OpenClaw policy prohibits third-party apps from
/// driving Claude's OAuth flow. Tokenomics installs the CLI and guides the user
/// to Anthropic's own wizard via Terminal — we do not intercept tokens or open
/// the OAuth URL ourselves.
///
/// **AppleScript note:** Launching Terminal via AppleScript triggers a macOS
/// Automation TCC prompt on first use. This is expected — it's the same prompt
/// any app gets when it tries to control another app via AppleScript. The user
/// sees it once per Tokenomics install.
actor ClaudeConnector: ProviderConnector {
    nonisolated let id: ProviderId = .claude
    nonisolated let pipelineKind: ConnectorPipelineKind = .multiStep

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "ClaudeConnector")

    private let provider: any UsageProvider
    private let runner: any ConnectorCommandRunning
    private let system: ConnectorSystem
    /// Adds `~/.local/bin` to the user's shell profile after an install. Injected so
    /// tests never edit the real home folder.
    private let updateShellPath: @Sendable () -> Void

    // MARK: - Internal state machine

    private enum ActivePhase {
        case none
        /// User tapped "Already have Claude Code?"; looking through their login shell.
        case lookingForSkippedTool
        /// Waiting for explicit user consent before installing Claude Code.
        case confirmingInstall
        /// Running Anthropic's native installer.
        case installingCLI(progress: Double?)
        /// Asking the installed Claude Code for its version before the sign-in
        /// preview, which describes what Terminal will do for that version.
        case checkingVersion
        /// Window 3 — numbered preview of the sign-in; "Open Terminal" fires from here.
        case previewingSignIn
        /// Asking macOS to open Terminal. Can take as long as the user leaves the
        /// "Tokenomics wants to control Terminal" prompt up, so it's its own step:
        /// the preview's button must not stay live (a second tap meant a second window).
        case openingTerminal
        /// Window 5 — Terminal is open, polling for credentials file.
        case awaitingExternalAuth
    }

    private var activePhase: ActivePhase = .none

    /// Have we shown the "Checking your Mac" intro yet this session?
    /// Used to display the DetectStep once before transitioning to the
    /// needsAction CTA, so the flow feels consistent regardless of
    /// whether Claude Code was already installed (Bug B).
    private var didStartDetection = false

    /// Set when the last check reported `.needsKeychainAccess`, so the confirm
    /// screen's button routes to the keychain request instead of the install chain.
    private var isAwaitingKeychainAccess = false

    /// The last "Allow Access" tap ended without access (user denied or cancelled).
    /// Without this the step would look unchanged and the tap would seem to do nothing.
    private var didDenyKeychainAccess = false

    /// Sign-in preview is for a user who already has Claude Code installed (expired
    /// session or unreadable keychain), so it gets the "again" wording.
    private var isReloginFlow = false

    /// Bumped on cancel / retry. Work still finishing in the background (an install,
    /// a Terminal launch waiting on macOS's permission prompt) checks it so it can't
    /// overwrite the state the user has since moved to.
    private var flowGeneration = 0

    /// Where the user's login shell found `claude` after they tapped "Skip this step".
    private var foundClaude: URL?

    /// Whether the installed Claude Code is too old for `claude auth login`, keyed
    /// by binary path so a reinstall is re-checked.
    private var legacySignInByPath: [String: Bool] = [:]

    // MARK: - Init

    init(
        provider: any UsageProvider = ClaudeProvider(),
        runner: any ConnectorCommandRunning = GuidedInstallRunner(),
        system: ConnectorSystem = .live,
        updateShellPath: @escaping @Sendable () -> Void = { ClaudeConnector.addLocalBinToShellPath() }
    ) {
        self.provider = provider
        self.runner = runner
        self.system = system
        self.updateShellPath = updateShellPath
    }

    // MARK: - ProviderConnector

    func currentStep() async -> ConnectorStep {
        // Surface a typed failure immediately if one was recorded.
        if let failure = failedState {
            return .failed(failure)
        }
        // A poll can be mid-check when the user cancels; what it then learns
        // belongs to the flow they left and must not start anything.
        let generation = flowGeneration

        switch activePhase {
        case .lookingForSkippedTool, .checkingVersion:
            return .detecting

        case .confirmingInstall:
            return confirmStep()

        case .installingCLI(let progress):
            return .installing(progress: progress)

        case .previewingSignIn:
            return previewStep(legacy: claudeURL().map { legacySignInByPath[$0.path] ?? false } ?? false)

        case .openingTerminal:
            return .awaitingExternalAuth(
                headline: "Opening Terminal…",
                body: "If macOS asks whether Tokenomics can control Terminal, **choose Allow**. Terminal opens right after."
            )

        case .awaitingExternalAuth:
            // Peek at the provider — credentials may have just appeared.
            let state = await provider.checkConnection()
            guard generation == flowGeneration else { return .detecting }
            guard case .awaitingExternalAuth = activePhase else { return await currentStep() }
            if case .connected(let plan) = state {
                activePhase = .none
                return .connected(plan: plan)
            }
            // A Terminal (re)login rewrites the keychain item, so our read now needs
            // the user's approval. Leave the waiting screen for the Allow Access step.
            if case .needsKeychainAccess = state {
                activePhase = .none
                return keychainAccessStep()
            }
            return .awaitingExternalAuth(
                headline: "Confirm login",
                body: "We're waiting for your successful login. **You'll know you're done when Terminal says Login successful** — close Terminal then and come back here.",
                reopenLabel: "Open Terminal again"
            )

        case .none:
            break
        }

        // No active phase — delegate to provider for terminal states.
        let state = Self.requiringBinary(await provider.checkConnection(), binaryPresent: { claudeURL() != nil })
        guard generation == flowGeneration else { return .detecting }
        // Reentrancy: a tap (skip, install) may have moved the phase while we awaited;
        // answer for the new phase instead of overwriting it with a stale verdict.
        guard case .none = activePhase, failedState == nil else { return await currentStep() }
        isAwaitingKeychainAccess = false
        // A different state means the denial is history; clear its note.
        if case .needsKeychainAccess = state {
            // keep the note
        } else {
            didDenyKeychainAccess = false
        }
        switch state {
        case .connected(let plan):
            return .connected(plan: plan)
        case .needsKeychainAccess:
            // Claude Code is signed in; macOS just hasn't let us read it. Not the
            // Terminal sign-in path. The polling loop only re-checks silently —
            // the macOS dialog fires solely from the user's tap on "Allow Access"
            // (confirmInstall).
            return keychainAccessStep()
        case .notInstalled:
            // Land on the install screen, not the misleading "Sign in with
            // Anthropic" CTA. The chain sets `.confirmingInstall` by the next
            // poll tick (or `.previewingSignIn` if the binary turns up after all).
            if !didStartDetection {
                didStartDetection = true
                Task { await self.startPrerequisiteChainFromPoll(generation: generation) }
            }
            return .detecting
        case .installedNoAuth, .authExpired:
            // Show "Checking your Mac" interstitial once before the
            // needsAction CTA — keeps the onboarding flow visually
            // consistent across providers (Bug B).
            if !didStartDetection {
                didStartDetection = true
                return .detecting
            }
            return .needsAction
        case .unavailable(let reason):
            return .failed(.unknown(reason))
        }
    }

    /// A leftover sign-in (a keychain item or `~/.claude/.credentials.json` from an
    /// earlier install) doesn't mean Claude Code is still on this Mac. Signing in
    /// needs the program, so with no binary we install first. Without this, a Mac
    /// that once had Claude Code skipped the install and typed `claude` into
    /// Terminal, which failed with "command not found".
    static func requiringBinary(
        _ state: ProviderConnectionState,
        binaryPresent: () -> Bool = { SystemPrerequisiteDetector.claudePath() != nil }
    ) -> ProviderConnectionState {
        switch state {
        case .installedNoAuth, .authExpired:
            return binaryPresent() ? state : .notInstalled
        default:
            return state
        }
    }

    func performPrimaryAction() async {
        let generation = flowGeneration
        switch activePhase {
        case .awaitingExternalAuth:
            // "Open Terminal again" — the window was closed, or macOS's permission
            // prompt was answered after the first attempt gave up.
            await openTerminalAndAwaitAuth()
            return
        case .none:
            break
        default:
            return
        }

        let state = Self.requiringBinary(await provider.checkConnection(), binaryPresent: { claudeURL() != nil })
        // The check can take seconds; a Back or Cancel meanwhile means the user
        // has left, so don't move on to the install or sign-in screens.
        guard generation == flowGeneration, case .none = activePhase else { return }
        switch state {
        case .connected:
            return
        case .notInstalled:
            await startPrerequisiteChain()
        case .installedNoAuth:
            // Binary is present, skip installs, go straight to preview.
            await enterSignInPreview()
        case .authExpired:
            isReloginFlow = true
            await enterSignInPreview()
        case .needsKeychainAccess:
            // Nothing to do: the next tick shows the "Allow Access" step. The macOS
            // dialog must only come from that button, never a sign-in-labelled CTA.
            return
        case .unavailable:
            return
        }
    }

    func cancel() async {
        await reset()
    }

    func clearFailure() async {
        await reset()
    }

    private func reset() async {
        // Bump first: the runner cancel below suspends, and work finishing meanwhile
        // must already see itself as stale.
        flowGeneration += 1
        activePhase = .none
        isAwaitingKeychainAccess = false
        didDenyKeychainAccess = false
        isReloginFlow = false
        failedState = nil
        // Re-arm so retry replays the detect intro.
        didStartDetection = false
        await runner.cancel()
    }

    func confirmInstall() async {
        // activePhase check: a stale flag must never hijack an install confirm step.
        if isAwaitingKeychainAccess, case .none = activePhase {
            await requestKeychainAccess()
            return
        }
        guard case .confirmingInstall = activePhase else { return }
        await installClaudeCode()
    }

    /// "Already have Claude Code?": look where the user's Terminal would (their
    /// login shell). Found → sign in with that copy. Not found → say so; opening
    /// Terminal with a `claude` that isn't there just shows "command not found"
    /// while this screen waits.
    func skipInstall() async {
        failedState = nil
        if isAwaitingKeychainAccess {
            // "Sign in again" from the keychain step: the binary is already installed.
            isAwaitingKeychainAccess = false
            didDenyKeychainAccess = false
            isReloginFlow = true
            await enterSignInPreview()
            return
        }
        guard case .confirmingInstall = activePhase else { return }
        activePhase = .lookingForSkippedTool
        let generation = flowGeneration
        let found: URL?
        if let fixed = system.claudePath() {
            found = fixed
        } else {
            found = await system.findInLoginShell("claude")
        }
        guard generation == flowGeneration, case .lookingForSkippedTool = activePhase else { return }
        guard let found else {
            Self.log.info("Skipped the Claude Code install but it couldn't be found")
            activePhase = .none
            failedState = .prerequisiteNotFound("Claude Code")
            return
        }
        foundClaude = found
        await enterSignInPreview()
    }

    /// Opens Terminal with the sign-in command, then waits for the credentials.
    /// The step changes before macOS is asked, so the button that started this is
    /// gone while macOS's "control Terminal" prompt is up.
    private func openTerminalAndAwaitAuth() async {
        let generation = flowGeneration
        activePhase = .openingTerminal
        let command = await signInCommand()
        // Reading the version can take seconds; a Back or Cancel meanwhile means
        // Terminal must not open.
        guard generation == flowGeneration else { return }
        guard let command else {
            activePhase = .none
            failedState = .prerequisiteNotFound("Claude Code")
            return
        }
        let result = await system.openTerminal(command)
        guard generation == flowGeneration, case .openingTerminal = activePhase else { return }
        switch result {
        case .opened:
            activePhase = .awaitingExternalAuth
        case .automationDenied:
            activePhase = .none
            failedState = .automationPermissionDenied
        case .failed(let message):
            Self.log.error("Terminal launch failed: \(message)")
            activePhase = .none
            failedState = .oauthFailed("Tokenomics couldn't open Terminal.")
        }
    }

    /// Called when the user taps the primary button on a `.previewExternalSteps` screen.
    /// Advances Window 3 → opens Terminal + Window 5.
    func advancePreview() async {
        guard case .previewingSignIn = activePhase else { return }
        await openTerminalAndAwaitAuth()
    }

    /// The "Allow Access" confirm step. Also arms `isAwaitingKeychainAccess` so the
    /// button routes to the keychain request rather than the install chain.
    private func keychainAccessStep() -> ConnectorStep {
        isAwaitingKeychainAccess = true
        return .confirmingInstall(
            title: "Allow keychain access",
            body: "Tokenomics needs permission to read your Claude Code sign-in. macOS may ask twice. Enter your Mac password and choose \"Always Allow\" each time."
                + (didDenyKeychainAccess ? "\n\nmacOS didn't allow access. Try again." : ""),
            skipLabel: "Signed out of Claude Code? Sign in again",
            primaryLabel: "Allow Access",
            signInFramed: true
        )
    }

    /// The one place onboarding triggers the macOS keychain dialog. The next poll
    /// tick re-checks the connection, which now hits the shared cache.
    private func requestKeychainAccess() async {
        let generation = flowGeneration
        let result = await ClaudeCredentialStore.shared.requestAccess()
        // The macOS dialog can stay up for a long time; if the user left or started
        // over meanwhile, its answer is about a screen that's gone.
        guard generation == flowGeneration else { return }
        switch result {
        case .needsAuthorization:
            didDenyKeychainAccess = true
        case .found, .notFound, .staleToken:
            // A stale token isn't a denial: the next tick routes to the re-login path.
            didDenyKeychainAccess = false
        }
    }

    // MARK: - Prerequisite chain

    private func startPrerequisiteChain() async {
        // The fresh scenario walks the install step even when Claude Code is on this Mac.
        if DetectionScenario.current == .fresh || claudeURL() == nil {
            activePhase = .confirmingInstall
            return
        }
        await enterSignInPreview()
    }

    /// Started by a poll, so the user may have cancelled, or a tap may have
    /// started the flow, by the time it runs.
    private func startPrerequisiteChainFromPoll(generation: Int) async {
        guard generation == flowGeneration, case .none = activePhase, failedState == nil else { return }
        await startPrerequisiteChain()
    }

    private func claudeURL() -> URL? { foundClaude ?? system.claudePath() }

    // MARK: - Sign-in command

    /// `claude auth login` arrived in Claude Code 2.1.41. Before that, `auth login`
    /// is read as a prompt and starts a full session, so older copies sign in
    /// through their own first-run setup instead.
    static let firstVersionWithAuthLogin = [2, 1, 41]

    /// True when `claude --version` output (e.g. "2.1.334 (Claude Code)") is at
    /// least `firstVersionWithAuthLogin`. Unreadable output counts as supported:
    /// every install Tokenomics makes is current, so guessing "old" would be wrong
    /// far more often than right.
    static func supportsAuthLogin(versionLine: String?) -> Bool {
        guard let token = versionLine?.split(separator: " ").first else { return true }
        let parts = token.split(separator: ".").map { Int($0) }
        guard !parts.isEmpty, parts.allSatisfy({ $0 != nil }) else { return true }
        let numbers = parts.compactMap { $0 }
        for (have, need) in zip(numbers + Array(repeating: 0, count: 3), firstVersionWithAuthLogin) where have != need {
            return have > need
        }
        return true
    }

    /// Checks the installed version (once per binary) before showing the sign-in
    /// preview, so the preview describes what Terminal will actually do.
    ///
    /// `claude --version` can take seconds. Meanwhile the phase says so: with no
    /// phase, a poll would run the full check and put back the screen the user just
    /// left (the keychain step, or a sign-in button that seems dead).
    private func enterSignInPreview() async {
        let generation = flowGeneration
        if let binary = claudeURL(), legacySignInByPath[binary.path] == nil {
            activePhase = .checkingVersion
            let version = await system.toolVersion(binary)
            guard generation == flowGeneration, case .checkingVersion = activePhase else { return }
            legacySignInByPath[binary.path] = !Self.supportsAuthLogin(versionLine: version)
        }
        guard generation == flowGeneration else { return }
        activePhase = .previewingSignIn
    }

    /// The Terminal command for this Mac's Claude Code, by full path: Anthropic's
    /// installer puts `claude` in `~/.local/bin`, usually not on the shell's PATH yet.
    private func signInCommand() async -> String? {
        guard let binary = claudeURL() else { return nil }
        let quoted = GuidedInstallRunner.shellQuoted(binary.path)
        if legacySignInByPath[binary.path] == nil {
            legacySignInByPath[binary.path] = !Self.supportsAuthLogin(versionLine: await system.toolVersion(binary))
        }
        return legacySignInByPath[binary.path] == true ? quoted : "\(quoted) auth login"
    }

    // MARK: - Install step

    private func installClaudeCode() async {
        let generation = flowGeneration
        activePhase = .installingCLI(progress: nil)
        do {
            let events = try await runner.installClaudeCodeNative()
            for await event in events {
                guard generation == flowGeneration else { return }
                switch event {
                case .progress(let p):
                    activePhase = .installingCLI(progress: p)
                case .log(let line):
                    Self.log.debug("[claude install] \(line)")
                case .completed:
                    // The installer can exit 0 without leaving a binary behind
                    // (e.g. a partial download) — confirm before moving on.
                    guard claudeURL() != nil else {
                        Self.log.error("Native installer exited 0 but no claude binary was found")
                        activePhase = .none
                        failedState = .missingPrerequisite("Claude Code")
                        return
                    }
                    Self.log.info("Claude Code installed successfully via native installer")
                    updateShellPath()
                    isReloginFlow = false
                    await enterSignInPreview()
                    return
                case .failed(let reason):
                    Self.log.error("Claude Code install failed: \(reason)")
                    activePhase = .none
                    failedState = classifyInstallFailure(reason)
                    return
                }
            }
            guard generation == flowGeneration else { return }
            Self.log.error("Claude Code install stream ended without a result")
            activePhase = .none
            failedState = .cliInstallFailed("")
        } catch {
            guard generation == flowGeneration else { return }
            Self.log.error("Claude Code install error: \(error.localizedDescription)")
            activePhase = .none
            failedState = .cliInstallFailed(error.localizedDescription)
        }
    }

    // MARK: - Shell PATH

    /// Adds `~/.local/bin` to the user's login-shell PATH so `claude` works when
    /// they type it in Terminal later. Anthropic's installer puts the binary there
    /// but only *prints* a note about PATH — it doesn't edit shell files.
    ///
    /// Best-effort and idempotent: skipped if the shell file already mentions
    /// `.local/bin`. Writes `~/.zprofile` for zsh (the macOS default) or
    /// `~/.bash_profile` for bash; other shells are left alone.
    static func addLocalBinToShellPath() {
        let home = NSHomeDirectory()
        guard let fileName = LoginShell.profileFileName else {
            log.info("Login shell \(LoginShell.path) not handled — leaving PATH alone")
            return
        }
        let profile = URL(fileURLWithPath: home).appendingPathComponent(fileName)
        let existing = (try? String(contentsOf: profile, encoding: .utf8)) ?? ""
        guard !existing.contains(".local/bin") else { return }

        let separator = existing.isEmpty || existing.hasSuffix("\n") ? "" : "\n"
        let addition = separator + """

        # Added by Tokenomics — Claude Code's installer puts `claude` here.
        export PATH="$HOME/.local/bin:$PATH"

        """
        do {
            if FileManager.default.fileExists(atPath: profile.path) {
                let handle = try FileHandle(forWritingTo: profile)
                defer { try? handle.close() }
                try handle.seekToEnd()
                try handle.write(contentsOf: Data(addition.utf8))
            } else {
                try addition.write(to: profile, atomically: true, encoding: .utf8)
            }
            log.info("Added ~/.local/bin to PATH in ~/\(fileName)")
        } catch {
            log.error("Couldn't update ~/\(fileName): \(error.localizedDescription)")
        }
    }

    // MARK: - Failure classification

    /// Maps the installer's last stderr line to a user-facing error. Network and
    /// region failures get plain copy; anything else passes the installer's own
    /// message through (it's written for humans).
    private func classifyInstallFailure(_ reason: String) -> ConnectorError {
        if reason.hasPrefix("EACCES:") {
            let path = String(reason.dropFirst("EACCES:".count))
            return .permissionDenied(path: path)
        }
        let lower = reason.lowercased()
        if lower.contains("could not resolve host") || lower.contains("connection refused")
            || lower.contains("curl") || lower.contains("download failed") {
            return .cliInstallFailed("Claude Code couldn't download. Check your internet connection and try again.")
        }
        return .cliInstallFailed(reason)
    }

    // MARK: - Error state

    /// When set, `currentStep()` returns `.failed` immediately regardless of `activePhase`.
    /// Cleared by the user tapping the recovery action (triggers a re-detect via
    /// `ConnectorViewModel.tappedRecovery()`).
    private var failedState: ConnectorError?

    // MARK: - Step copy

    private func confirmStep() -> ConnectorStep {
        // Name the file we actually edit (zsh vs bash), and none for other shells.
        let pathNote = LoginShell.profileFileName.map {
            " Tokenomics also adds a line to ~/\($0) so Terminal can find Claude Code."
        } ?? ""
        return .confirmingInstall(
            title: "Install Claude Code",
            body: "Tokenomics will install Claude Code for you. About 1 minute, no password needed.",
            commandPreview: "curl -fsSL https://claude.ai/install.sh | bash",
            footnote: "This is Anthropic's official installer, straight from claude.com's setup docs. It installs into your home folder." + pathNote,
            skipLabel: "Already have Claude Code? Skip this step"
        )
    }

    private func previewStep(legacy: Bool) -> ConnectorStep {
        let body: String
        let items: [String]
        if legacy {
            // Older Claude Code signs in during its first-run setup (`claude`).
            body = "Your version of Claude Code signs in as part of its setup in Terminal. Here's what's going to happen:"
            items = [
                "**Pick a text style** in Terminal, then **Claude account with subscription** if you're on Pro / Max",
                "**Sign in** in the browser window that opens and **authorize** Claude Code",
                "**Paste the code** into Terminal, only if your browser shows one",
                "**Come back here** when Terminal says **Login successful**",
            ]
        } else {
            body = isReloginFlow
                ? "Claude Code needs you to sign in again before Tokenomics can read your usage. Walk through the steps Anthropic has laid out — we're here to guide you. Here's what's going to happen:"
                : "Next, sign in with your Anthropic account. Claude Code starts it from Terminal — here's what's going to happen:"
            items = [
                "**Sign in** in the browser window that opens — use your **Claude account** if you're on Pro / Max",
                "**Authorize** Claude Code to connect to your account",
                "**Paste the code** into Terminal, only if your browser shows one",
                "**Come back here** when Terminal says **Login successful**",
            ]
        }
        return .previewExternalSteps(
            headline: isReloginFlow ? "Sign in to Claude Code again" : "Sign in to Claude Code",
            body: body,
            groupLabel: "To sign in, you'll:",
            startingNumber: 1,
            items: items,
            primaryLabel: "Open Terminal"
        )
    }
}
