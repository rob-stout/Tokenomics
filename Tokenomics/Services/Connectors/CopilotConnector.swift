import Foundation
import os

/// Guided-mode connector for GitHub Copilot.
///
/// Flow (Pattern C — two confirms + `gh auth login`):
///   1. `currentStep()` checks for the `gh` CLI, and for Homebrew only if `gh` is missing.
///   2. If Homebrew missing: `.confirmingInstall(.homebrew)` → install → re-detect.
///   3. If `gh` missing: `.confirmingInstall(.ghCLI)` → `brew install gh` → re-detect.
///   4. Once `gh` is present, runs `gh auth login --web --git-protocol=https` as a
///      hidden subprocess (`.startingSignIn`). Without a terminal, gh doesn't open
///      the browser itself: it prints a one-time code and github.com/login/device,
///      and Tokenomics opens that page and shows the code (`.awaitingOAuth(code:)`).
///   5. Polling loop re-calls `currentStep()` every 1.5s. When `CopilotProvider`
///      returns `.connected`, the flow is done.
///
/// Legacy PAT path: `onRequestAuth` fires the PAT sheet for power users who arrive
/// through AIConnectionsView's dormant sheet path. The guided window always uses
/// the `gh auth login` flow above.
actor CopilotConnector: ProviderConnector {
    nonisolated let id: ProviderId = .copilot
    nonisolated let pipelineKind: ConnectorPipelineKind = .multiStep

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "CopilotConnector")

    private let provider: any UsageProvider
    private let runner: any ConnectorCommandRunning
    private let system: ConnectorSystem

    /// Legacy escape hatch — fires the PAT sheet if the connector is instantiated
    /// with an auth callback (Settings → Connections PAT flow). Nil in guided window.
    private let onRequestAuth: (@Sendable @MainActor () -> Void)?  // optional = implicitly escaping

    // MARK: - Internal state machine

    private enum ActivePhase {
        /// No action in progress — detect from scratch.
        case none
        /// User tapped "Already have it? Skip"; looking for the tool through their login shell.
        case lookingForSkippedTool
        /// Waiting for user to confirm an install step.
        case confirmingInstall(PrerequisiteKind)
        /// Installing Homebrew (as a dependency).
        case installingDependency(name: String, progress: Double?)
        /// Homebrew's installer is running in a Terminal window we opened.
        case installingInTerminal(name: String)
        /// Installing the `gh` CLI via Homebrew.
        case installingCLI(progress: Double?)
        /// `gh auth login` is starting; no code or link yet.
        case startingSignIn
        /// GitHub's device page is open; waiting for the user to enter the code.
        case awaitingOAuth(code: String?)
    }

    private enum PrerequisiteKind {
        case homebrew, ghCLI

        var displayName: String {
            switch self {
            case .homebrew: return "Homebrew"
            case .ghCLI: return "GitHub CLI"
            }
        }

        var commandName: String {
            switch self {
            case .homebrew: return "brew"
            case .ghCLI: return "gh"
            }
        }
    }

    private var activePhase: ActivePhase = .none

    /// When set, `currentStep()` returns `.failed` immediately. Cleared on cancel/skip.
    private var failedState: ConnectorError?

    /// Have we shown the "Checking your Mac" intro yet this session?
    /// Used to display the DetectStep once before transitioning to the
    /// appropriate needsAction CTA, so the flow feels consistent regardless
    /// of whether `gh` was already installed (Bug B).
    private var didStartDetection = false

    /// Bumped on every `launchLogin()` and on cancel, so a stopped `gh auth login`'s
    /// late events can't touch the current attempt's state.
    private var launchGeneration = 0

    /// Bumped on cancel / retry. An install still finishing in the background checks
    /// it so a cancelled install can't come back later as an error screen.
    private var flowGeneration = 0

    /// GitHub's device page from the running `gh auth login`. "Reopen browser"
    /// opens it again, keeping the code on screen valid; starting a new login
    /// would replace the code the user may already have typed.
    private var signInURL: URL?

    /// Where the user's login shell found a tool after they tapped "Skip this step".
    private var foundBrew: URL?
    private var foundGh: URL?

    // MARK: - Init

    init(provider: any UsageProvider = CopilotProvider(),
         runner: any ConnectorCommandRunning = GuidedInstallRunner(),
         system: ConnectorSystem = .live,
         onRequestAuth: (@Sendable @MainActor () -> Void)? = nil) {
        self.provider = provider
        self.runner = runner
        self.system = system
        self.onRequestAuth = onRequestAuth
    }

    // MARK: - ProviderConnector

    func currentStep() async -> ConnectorStep {
        if let failure = failedState { return .failed(failure) }
        // A poll can be mid-check when the user cancels; what it then learns
        // belongs to the flow they left and must not start anything.
        let generation = flowGeneration

        switch activePhase {
        case .lookingForSkippedTool:
            return .detecting

        case .confirmingInstall(let kind):
            return confirmStep(for: kind)

        case .installingDependency(let name, let progress):
            return .installingDependency(name: name, progress: progress)

        case .installingInTerminal(let name):
            return .installingInTerminal(name: name)

        case .installingCLI(let progress):
            return .installing(progress: progress)

        case .startingSignIn, .awaitingOAuth:
            // Peek at the provider — the gh token may have just appeared.
            let state = await provider.checkConnection()
            guard generation == flowGeneration else { return .detecting }
            if case .connected(let plan) = state {
                activePhase = .none
                signInURL = nil
                return .connected(plan: plan)
            }
            if case .awaitingOAuth(let code) = activePhase { return .awaitingOAuth(code: code) }
            if case .startingSignIn = activePhase { return .startingSignIn }
            return await currentStep()

        case .none:
            break
        }

        // No active phase — delegate to provider for terminal states.
        let state = requiringBinary(await provider.checkConnection())
        guard generation == flowGeneration else { return .detecting }
        guard case .none = activePhase, failedState == nil else { return await currentStep() }
        switch state {
        case .connected(let plan):
            return .connected(plan: plan)
        case .notInstalled where ghURL() == nil:
            // Land on the install steps, not a "Sign in with GitHub" button that
            // would only lead to them. Same as Gemini and Codex: the chain sets
            // `.confirmingInstall(...)` by the next poll. Not latched: the chain
            // does nothing once a phase is set, and a latch left on by an earlier
            // check would leave this screen checking forever.
            didStartDetection = true
            Task { await self.startInstallChainFromDetection(generation: generation) }
            return .detecting
        case .notInstalled, .installedNoAuth, .authExpired, .needsKeychainAccess:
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

    func performPrimaryAction() async {
        let generation = flowGeneration
        switch activePhase {
        case .awaitingOAuth:
            // "Reopen browser": same page, same code, while that login is still waiting.
            if let signInURL {
                await system.openURL(signInURL)
            } else {
                await relaunchLoginUnlessConnected()
            }
            return
        case .none:
            break
        default:
            return
        }

        // Legacy PAT path: if the connector was initialised with a PAT callback and
        // gh is already installed, surface the PAT sheet instead of the guided flow.
        if let onRequestAuth, ghURL() != nil {
            await MainActor.run { onRequestAuth() }
            return
        }

        let state = requiringBinary(await provider.checkConnection())
        // The check can take seconds; a Back or Cancel meanwhile means the user
        // has left, and `gh auth login` must not start (it opens the browser).
        guard generation == flowGeneration, case .none = activePhase else { return }
        switch state {
        case .connected:
            return
        case .notInstalled:
            await startPrerequisiteChain()
        case .installedNoAuth, .authExpired, .needsKeychainAccess:
            await launchLogin()
        case .unavailable:
            return
        }
    }

    func cancel() async {
        await reset()
    }

    func clearFailure() async {
        // Retry starts over, so anything still running from the failed attempt stops too.
        await reset()
    }

    func confirmInstall() async {
        guard case .confirmingInstall(let kind) = activePhase else { return }
        switch kind {
        case .homebrew:
            await installHomebrew()
        case .ghCLI:
            await installGhCLI()
        }
    }

    /// "Already have X? Skip this step": look where the user's Terminal would. If
    /// X turns up, carry on with it; if not, say so instead of showing the same
    /// install screen again.
    func skipInstall() async {
        guard case .confirmingInstall(let kind) = activePhase else { return }
        failedState = nil
        activePhase = .lookingForSkippedTool
        let generation = flowGeneration
        let found = await locate(kind)
        guard generation == flowGeneration, case .lookingForSkippedTool = activePhase else { return }
        guard let found else {
            Self.log.info("Skipped \(kind.displayName) but it couldn't be found")
            activePhase = .none
            failedState = .prerequisiteNotFound(kind.displayName)
            return
        }
        switch kind {
        case .homebrew: foundBrew = found
        case .ghCLI: foundGh = found
        }
        activePhase = .none
        await startPrerequisiteChain()
    }

    // MARK: - Reset

    private func reset() async {
        // Bump first: the runner cancel below suspends, and events arriving meanwhile
        // must already see themselves as stale.
        flowGeneration += 1
        launchGeneration += 1
        activePhase = .none
        failedState = nil
        signInURL = nil
        didStartDetection = false
        await runner.cancel()
    }

    // MARK: - Prerequisite chain

    /// Asks only for what's missing: with `gh` already present, Homebrew isn't needed.
    private func startPrerequisiteChain() async {
        if ghURL() != nil {
            await launchLogin()
            return
        }
        if brewURL() != nil {
            activePhase = .confirmingInstall(.ghCLI)
            return
        }
        activePhase = .confirmingInstall(.homebrew)
    }

    /// Started by a poll, so the user may have moved on (Cancel, a tap) by the
    /// time it runs. Only asks what to install; with `gh` present the sign-in
    /// waits for the user's tap.
    private func startInstallChainFromDetection(generation: Int) async {
        guard generation == flowGeneration, case .none = activePhase, failedState == nil, ghURL() == nil else { return }
        await startPrerequisiteChain()
    }

    private func brewURL() -> URL? { foundBrew ?? system.homebrewPath() }
    private func ghURL() -> URL? { foundGh ?? system.ghPath() }

    private func locate(_ kind: PrerequisiteKind) async -> URL? {
        let fixed: URL?
        switch kind {
        case .homebrew: fixed = system.homebrewPath()
        case .ghCLI: fixed = system.ghPath()
        }
        if let fixed { return fixed }
        return await system.findInLoginShell(kind.commandName)
    }

    /// `CopilotProvider` counts a leftover gh config file as "installed". Signing in
    /// needs `gh` itself, so without it we route to the install chain instead of a
    /// "Sign in" button that can't work.
    private func requiringBinary(_ state: ProviderConnectionState) -> ProviderConnectionState {
        switch state {
        case .installedNoAuth, .authExpired, .needsKeychainAccess:
            return ghURL() != nil ? state : .notInstalled
        default:
            return state
        }
    }

    // MARK: - Install steps

    private func installHomebrew() async {
        let generation = flowGeneration
        activePhase = .installingInTerminal(name: "Homebrew")
        do {
            let events = try await runner.installHomebrew()
            for await event in events {
                guard generation == flowGeneration else { return }
                switch event {
                case .progress:
                    break
                case .log(let line):
                    Self.log.debug("[brew] \(line)")
                case .completed:
                    Self.log.info("Homebrew installed successfully")
                    activePhase = .none
                    await startPrerequisiteChain()
                    return
                case .failed(let reason):
                    Self.log.error("Homebrew install failed: \(reason)")
                    activePhase = .none
                    failedState = classifyHomebrewFailure(reason)
                    return
                }
            }
            endedWithoutResult(generation)
        } catch {
            guard generation == flowGeneration else { return }
            Self.log.error("Homebrew install error: \(error.localizedDescription)")
            activePhase = .none
            failedState = .cliInstallFailed(error.localizedDescription)
        }
    }

    private func installGhCLI() async {
        guard let brewPath = brewURL() else {
            Self.log.error("brew not found — cannot install gh")
            activePhase = .none
            failedState = .missingPrerequisite("Homebrew")
            return
        }
        let generation = flowGeneration
        activePhase = .installingCLI(progress: nil)
        do {
            let events = try await runner.installViaHomebrew(brewPath: brewPath, formula: "gh", isCask: false)
            for await event in events {
                guard generation == flowGeneration else { return }
                switch event {
                case .progress(let p):
                    activePhase = .installingCLI(progress: p)
                case .log(let line):
                    Self.log.debug("[gh install] \(line)")
                case .completed:
                    Self.log.info("gh CLI installed successfully")
                    if ghURL() == nil { foundGh = system.installedBesideBrew("gh", brew: brewPath) }
                    guard ghURL() != nil else {
                        activePhase = .none
                        failedState = .missingPrerequisite("GitHub CLI")
                        return
                    }
                    activePhase = .none
                    await launchLogin()
                    return
                case .failed(let reason):
                    Self.log.error("gh install failed: \(reason)")
                    activePhase = .none
                    failedState = classifyBrewFormulaFailure(reason)
                    return
                }
            }
            endedWithoutResult(generation)
        } catch {
            guard generation == flowGeneration else { return }
            Self.log.error("gh install error: \(error.localizedDescription)")
            activePhase = .none
            failedState = .cliInstallFailed(error.localizedDescription)
        }
    }

    /// An install stream that stops without saying how it went would otherwise
    /// leave the progress screen up until the stuck timer fires.
    private func endedWithoutResult(_ generation: Int) {
        guard generation == flowGeneration else { return }
        Self.log.error("Install stream ended without a result")
        activePhase = .none
        failedState = .cliInstallFailed("")
    }

    // MARK: - Login pipeline

    private func launchLogin() async {
        guard let ghURL = ghURL() else {
            Self.log.error("gh binary not found — cannot launch auth login")
            activePhase = .none
            failedState = .prerequisiteNotFound("GitHub CLI")
            return
        }

        launchGeneration += 1
        let generation = launchGeneration
        signInURL = nil
        activePhase = .startingSignIn
        await runner.cancel()
        guard generation == launchGeneration else { return }

        do {
            let handle = try await runner.runCommand(
                executable: ghURL,
                args: ["auth", "login", "--web", "--git-protocol=https"]
            )

            for await event in handle.events {
                guard generation == launchGeneration else { return }
                switch event {
                case .stdout(let line):
                    Self.log.debug("[gh stdout] \(line)")
                case .stderr(let line):
                    Self.log.debug("[gh stderr] \(line)")
                case .deviceCode(let url, let code):
                    // Without a terminal gh only prints the code and the page; it
                    // doesn't open the browser, so we do, exactly once per login.
                    let isFirstLink = signInURL == nil
                    signInURL = url
                    activePhase = .awaitingOAuth(code: code)
                    if isFirstLink { await system.openURL(url) }
                    Self.log.info("gh auth device-code URL: \(url)")
                case .exited(let code):
                    Self.log.info("gh auth login exited with code \(code)")
                    await handleLoginExit(code: code, generation: generation)
                }
            }
        } catch {
            guard generation == launchGeneration else { return }
            Self.log.error("gh auth login error: \(error.localizedDescription)")
            activePhase = .none
            failedState = .oauthFailed("Tokenomics couldn't start the GitHub CLI. Try again.")
        }
    }

    /// "Reopen browser" with no login running. Right after `gh auth login` exits
    /// successfully there is no page to reopen but the screen hasn't moved on yet;
    /// a new login then would show a second code and keep running after the flow
    /// connects.
    private func relaunchLoginUnlessConnected() async {
        let generation = flowGeneration
        let state = await provider.checkConnection()
        guard generation == flowGeneration, case .awaitingOAuth = activePhase, signInURL == nil else { return }
        if case .connected = state {
            activePhase = .none
            return
        }
        await launchLogin()
    }

    /// `gh auth login` exits once GitHub confirms the code. An exit without a
    /// Copilot connection is a dead end, so say which kind instead of waiting.
    private func handleLoginExit(code: Int32, generation: Int) async {
        signInURL = nil
        let state = await provider.checkConnection()
        guard generation == launchGeneration else { return }
        activePhase = .none
        // Connected: with no phase left, the next check reports it.
        if case .connected = state { return }
        failedState = .oauthFailed(code == 0
            // Signed in, but the Copilot check behind it failed (no Copilot on the
            // account, or GitHub couldn't be reached).
            ? "You're signed in to GitHub, but Tokenomics couldn't load Copilot for that account. Check that Copilot is turned on for it, then try again."
            : "The GitHub CLI stopped before sign-in finished.")
    }

    // MARK: - Failure classification

    private func classifyHomebrewFailure(_ reason: String) -> ConnectorError {
        if reason == GuidedInstallRunner.automationDeniedReason {
            return .automationPermissionDenied
        }
        let lower = reason.lowercased()
        if lower.contains("user canceled") || lower.contains("errAEEventNotPermitted".lowercased())
            || lower.contains("not allowed to send apple events") {
            return .homebrewInstallCancelled
        }
        if lower.contains("curl") || lower.contains("network") || lower.contains("connection refused")
            || lower.contains("could not resolve host") {
            return .homebrewNotReachable
        }
        return .cliInstallFailed(reason)
    }

    private func classifyBrewFormulaFailure(_ reason: String) -> ConnectorError {
        if reason.hasPrefix("EACCES:") {
            let path = String(reason.dropFirst("EACCES:".count))
            return .permissionDenied(path: path)
        }
        let lower = reason.lowercased()
        if lower.contains("network") || lower.contains("curl") || lower.contains("connection refused") {
            return .homebrewNotReachable
        }
        return .cliInstallFailed(reason)
    }

    // MARK: - Confirm step copy

    private func confirmStep(for kind: PrerequisiteKind) -> ConnectorStep {
        switch kind {
        case .homebrew:
            return .confirmingInstall(
                title: "Install Homebrew",
                body: "Tokenomics needs Homebrew to install the GitHub CLI. Homebrew is the standard Mac package manager — about 2 minutes to install.",
                commandPreview: "/bin/bash -c \"$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\"",
                footnote: "We'll open Terminal and install Homebrew with your permission. You'll be asked for your password once. This is Homebrew's official installer, straight from brew.sh.",
                skipLabel: "Already have Homebrew? Skip this step"
            )
        case .ghCLI:
            return .confirmingInstall(
                title: "Install GitHub CLI",
                body: "Now we'll install the GitHub CLI (gh). It's what connects Tokenomics to your Copilot account — no GitHub token setup needed.",
                commandPreview: "brew install gh",
                footnote: "The GitHub CLI is GitHub's official tool for connecting to your account. Tokenomics runs `gh auth login` after this — same flow you'd use in Terminal.",
                skipLabel: "Already have gh? Skip this step"
            )
        }
    }
}
