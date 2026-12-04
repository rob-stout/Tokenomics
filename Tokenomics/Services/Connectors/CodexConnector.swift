import Foundation
import AppKit
import os

/// Guided-mode connector for OpenAI's Codex CLI.
///
/// Flow (system-Node path):
///   1. `.detecting` — checks for the Codex CLI, then (only if needed) Node.js, then Homebrew.
///   2. For each missing prerequisite, the connector waits in `.confirmingInstall` until the
///      user taps "Continue". Then it installs via `GuidedInstallRunner` and re-detects.
///   3. Once all prerequisites are present, it launches `codex login` as a hidden subprocess
///      (`.startingSignIn`). `codex login` opens the browser itself and prints the sign-in
///      link; seeing the link moves us to `.awaitingOAuth`.
///   4. The polling loop re-calls `currentStep()` every 1.5s. When `~/.codex/auth.json`
///      appears, `CodexProvider` returns `.connected` and the flow is done.
///
/// Policy note: Tokenomics runs `codex login` (the official CLI auth flow) as a subprocess
/// and reads the local auth.json it produces. No OpenAI backend calls are made directly.
actor CodexConnector: ProviderConnector {
    nonisolated let id: ProviderId = .codex
    nonisolated let pipelineKind: ConnectorPipelineKind = .multiStep

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "CodexConnector")
    private static let npmPackage = "@openai/codex"

    private let provider: any UsageProvider
    private let runner: any ConnectorCommandRunning
    private let system: ConnectorSystem

    // MARK: - Internal state machine

    /// Which prerequisite (or login phase) the connector is currently handling.
    private enum ActivePhase {
        case none
        /// User tapped "Already have it? Skip"; looking for the tool through their login shell.
        case lookingForSkippedTool
        /// Waiting for user to confirm before installing a prerequisite or the CLI itself.
        case confirmingInstall(PrerequisiteKind)
        /// Installing a prerequisite (Homebrew, Node.js).
        case installingDependency(name: String, progress: Double?)
        /// Homebrew's installer is running in a Terminal window we opened.
        case installingInTerminal(name: String)
        /// Installing the primary Codex CLI.
        case installingCLI(progress: Double?)
        /// `codex login` is starting; it hasn't opened the browser yet.
        case startingSignIn
        /// `codex login` opened the browser; waiting for the OAuth flow to complete.
        case awaitingOAuth
    }

    private enum PrerequisiteKind {
        case homebrew, node, codexCLI

        var displayName: String {
            switch self {
            case .homebrew: return "Homebrew"
            case .node: return "Node.js"
            case .codexCLI: return "Codex CLI"
            }
        }

        /// The command the rest of the flow needs from this prerequisite.
        var commandName: String {
            switch self {
            case .homebrew: return "brew"
            case .node: return "npm"
            case .codexCLI: return "codex"
            }
        }
    }

    private var activePhase: ActivePhase = .none

    /// First-poll latch: when the connector enters in `.notInstalled`, the
    /// initial `currentStep()` returns `.detecting` and kicks off the prereq
    /// chain in the background. Subsequent polls return `.detecting` until the
    /// chain transitions `activePhase` to `.confirmingInstall(...)`. Reset on
    /// `clearFailure()` so retry replays the same intro.
    private var didStartDetection = false

    /// When set, `currentStep()` returns `.failed` immediately. Cleared on cancel/skip.
    private var failedState: ConnectorError?

    /// Bumped on every `launchLogin()` and on cancel, so a stopped `codex login`'s
    /// late events can't touch the current attempt's state.
    private var launchGeneration = 0

    /// Bumped on cancel / retry. An install still finishing in the background checks
    /// it so a cancelled install can't come back later as an error screen.
    private var flowGeneration = 0

    /// The sign-in link the running `codex login` printed. "Reopen browser" opens
    /// it again instead of starting a second login (which would fight the first
    /// one for its local callback port).
    private var signInURL: URL?

    /// Where the user's login shell found a tool after they tapped "Skip this step".
    private var foundBrew: URL?
    private var foundNpm: URL?
    private var foundCLI: URL?

    // MARK: - Init

    init(
        provider: any UsageProvider = CodexProvider(),
        runner: any ConnectorCommandRunning = GuidedInstallRunner(),
        system: ConnectorSystem = .live
    ) {
        self.provider = provider
        self.runner = runner
        self.system = system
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
            // Peek at the provider — auth.json may have just appeared.
            let state = await provider.checkConnection()
            guard generation == flowGeneration else { return .detecting }
            if case .connected(let plan) = state {
                activePhase = .none
                signInURL = nil
                return .connected(plan: plan)
            }
            if case .awaitingOAuth = activePhase { return .awaitingOAuth(code: nil) }
            if case .startingSignIn = activePhase { return .startingSignIn }
            return await currentStep()
        case .none:
            break
        }

        // No active phase — delegate to provider for terminal states.
        let state = requiringBinary(await provider.checkConnection())
        guard generation == flowGeneration else { return .detecting }
        // Reentrancy: a tap may have moved the phase while we awaited.
        guard case .none = activePhase, failedState == nil else { return await currentStep() }
        switch state {
        case .connected(let plan):
            return .connected(plan: plan)
        case .notInstalled:
            // Land on the prereq checklist, not the misleading "Sign in with
            // OpenAI" CTA. Kick off the chain async — by the next 1.5s poll
            // tick activePhase will be `.confirmingInstall(...)` for whichever
            // prereq is missing first.
            if !didStartDetection {
                didStartDetection = true
                Task { await self.startPrerequisiteChainFromPoll(generation: generation) }
            }
            return .detecting
        case .installedNoAuth, .authExpired, .needsKeychainAccess:
            // Prereqs are all there — only sign-in remains. Still show the
            // "Checking your Mac" interstitial once so the user gets the
            // same coherent flow regardless of what was already installed
            // (Bug B).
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
            // "Reopen browser": show the same sign-in page again while the login is
            // still waiting for it; start a fresh login only if that one is gone.
            if let signInURL {
                await system.openURL(signInURL)
            } else {
                await relaunchLoginUnlessConnected()
            }
            return
        case .none:
            break
        default:
            // Mid-install or still starting — nothing to do on primary tap.
            return
        }

        let state = requiringBinary(await provider.checkConnection())
        // The check can take seconds; a Back or Cancel meanwhile means the user
        // has left, and `codex login` must not start (it opens the browser).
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

    func clearInstallCache() async {
        await runner.clearNpmCache()
    }

    func confirmInstall() async {
        guard case .confirmingInstall(let kind) = activePhase else { return }
        switch kind {
        case .homebrew:
            await installHomebrew()
        case .node:
            await installNode()
        case .codexCLI:
            await installCLI()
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
        case .node: foundNpm = found
        case .codexCLI: foundCLI = found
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

    /// Asks only for what's missing: an existing Codex CLI goes straight to sign-in,
    /// and an existing Node.js doesn't need Homebrew.
    private func startPrerequisiteChain() async {
        if codexURL() != nil {
            await launchLogin()
            return
        }
        if npmURL() != nil {
            activePhase = .confirmingInstall(.codexCLI)
            return
        }
        if brewURL() != nil {
            activePhase = .confirmingInstall(.node)
            return
        }
        activePhase = .confirmingInstall(.homebrew)
    }

    /// Started by a poll, so the user may have cancelled, or a tap may have
    /// started the flow, by the time it runs.
    private func startPrerequisiteChainFromPoll(generation: Int) async {
        guard generation == flowGeneration, case .none = activePhase, failedState == nil else { return }
        await startPrerequisiteChain()
    }

    private func brewURL() -> URL? { foundBrew ?? system.homebrewPath() }
    private func npmURL() -> URL? { foundNpm ?? system.npmPath() }
    private func codexURL() -> URL? { foundCLI ?? system.cliPath("codex") }

    private func locate(_ kind: PrerequisiteKind) async -> URL? {
        let fixed: URL?
        switch kind {
        case .homebrew: fixed = system.homebrewPath()
        case .node: fixed = system.npmPath()
        case .codexCLI: fixed = system.cliPath("codex")
        }
        if let fixed { return fixed }
        return await system.findInLoginShell(kind.commandName)
    }

    /// `CodexProvider` counts a leftover `~/.codex` folder as "installed". Signing in
    /// needs the program itself, so without it we route to the install chain instead
    /// of a "Sign in" button that can't work.
    private func requiringBinary(_ state: ProviderConnectionState) -> ProviderConnectionState {
        switch state {
        case .installedNoAuth, .authExpired, .needsKeychainAccess:
            return codexURL() != nil ? state : .notInstalled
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

    private func installNode() async {
        guard let brewPath = brewURL() else {
            Self.log.error("brew not found — cannot install Node.js")
            activePhase = .none
            failedState = .missingPrerequisite("Homebrew")
            return
        }
        let generation = flowGeneration
        activePhase = .installingDependency(name: "Node.js", progress: nil)
        do {
            let events = try await runner.installViaHomebrew(brewPath: brewPath, formula: "node", isCask: false)
            for await event in events {
                guard generation == flowGeneration else { return }
                switch event {
                case .progress(let p):
                    activePhase = .installingDependency(name: "Node.js", progress: p)
                case .log(let line):
                    Self.log.debug("[node install] \(line)")
                case .completed:
                    Self.log.info("Node.js installed successfully")
                    activePhase = .none
                    if npmURL() == nil { foundNpm = system.installedBesideBrew("npm", brew: brewPath) }
                    // Asking to install Node.js again would loop; say it can't be found.
                    guard npmURL() != nil else {
                        failedState = .missingPrerequisite("Node.js")
                        return
                    }
                    await startPrerequisiteChain()
                    return
                case .failed(let reason):
                    Self.log.error("Node.js install failed: \(reason)")
                    activePhase = .none
                    failedState = classifyBrewFormulaFailure(reason)
                    return
                }
            }
            endedWithoutResult(generation)
        } catch {
            guard generation == flowGeneration else { return }
            Self.log.error("Node.js install error: \(error.localizedDescription)")
            activePhase = .none
            failedState = .cliInstallFailed(error.localizedDescription)
        }
    }

    private func installCLI() async {
        guard let npmPath = npmURL() else {
            Self.log.error("npm not found — cannot install Codex CLI")
            activePhase = .none
            failedState = .missingPrerequisite("Node.js")
            return
        }
        let generation = flowGeneration
        activePhase = .installingCLI(progress: nil)
        do {
            let events = try await runner.installNpmPackage(npmPath: npmPath, package: Self.npmPackage)
            for await event in events {
                guard generation == flowGeneration else { return }
                switch event {
                case .progress(let p):
                    activePhase = .installingCLI(progress: p)
                case .log(let line):
                    Self.log.debug("[npm] \(line)")
                case .completed:
                    Self.log.info("Codex CLI installed successfully")
                    guard codexURL() != nil else {
                        activePhase = .none
                        failedState = .missingPrerequisite("Codex CLI")
                        return
                    }
                    await launchLogin()
                    return
                case .failed(let reason):
                    Self.log.error("Codex CLI install failed: \(reason)")
                    activePhase = .none
                    failedState = classifyNpmFailure(reason)
                    return
                }
            }
            endedWithoutResult(generation)
        } catch {
            guard generation == flowGeneration else { return }
            Self.log.error("Codex CLI install error: \(error.localizedDescription)")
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

    private func classifyNpmFailure(_ reason: String) -> ConnectorError {
        if reason.hasPrefix("EACCES:") {
            let path = String(reason.dropFirst("EACCES:".count))
            return .permissionDenied(path: path)
        }
        return .cliInstallFailed(reason)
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
        // AppleScript parser errors are Tokenomics bugs, not user-actionable —
        // log the raw text and show generic copy.
        let technicalMarkers = ["unknown token", "syntax error", "expected", "applescript",
                                "osascript", "nsapplescripterror", "errosacanttellwhat"]
        if technicalMarkers.contains(where: lower.contains) {
            Self.log.error("Suppressing technical Homebrew error from UI: \(reason, privacy: .public)")
            return .cliInstallFailed("")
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

    // MARK: - Login pipeline

    /// Runs `codex login`, which starts a local callback server, opens the browser
    /// itself and prints the same link "if your browser did not open". We only
    /// read that link (opening it too would show a second tab).
    private func launchLogin() async {
        guard let binary = codexURL() else {
            Self.log.error("codex binary not found — cannot launch login")
            activePhase = .none
            failedState = .prerequisiteNotFound("Codex CLI")
            return
        }

        launchGeneration += 1
        let generation = launchGeneration
        signInURL = nil
        activePhase = .startingSignIn
        // A previous login would still hold the local callback port.
        await runner.cancel()
        guard generation == launchGeneration else { return }

        do {
            let handle = try await runner.runCommand(executable: binary, args: ["login"])
            for await event in handle.events {
                guard generation == launchGeneration else { return }
                switch event {
                case .stdout(let line):
                    Self.log.debug("[codex stdout] \(line)")
                case .stderr(let line):
                    Self.log.debug("[codex stderr] \(line)")
                case .deviceCode(let url, _):
                    // Not a device code: the browser sign-in link. Any "code" the
                    // scanner pulled out of it is noise from the URL's query string.
                    signInURL = url
                    activePhase = .awaitingOAuth
                    Self.log.info("Codex sign-in link detected")
                case .exited(let code):
                    Self.log.info("codex login exited with code \(code)")
                    await handleLoginExit(generation: generation)
                }
            }
        } catch {
            guard generation == launchGeneration else { return }
            Self.log.error("codex login error: \(error.localizedDescription)")
            activePhase = .none
            failedState = .oauthFailed("Tokenomics couldn't start Codex CLI. Try again.")
        }
    }

    /// "Reopen browser" with no login running. Right after `codex login` exits
    /// successfully there is no link to reopen but the screen hasn't moved on yet;
    /// a new login then would open a second sign-in and keep running after the
    /// flow connects.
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

    /// `codex login` exits once it has saved the sign-in. Exiting without one means
    /// the sign-in can't finish anymore (an error, a timeout, the port was busy),
    /// so say so instead of waiting on a process that's gone.
    private func handleLoginExit(generation: Int) async {
        signInURL = nil
        let state = await provider.checkConnection()
        guard generation == launchGeneration else { return }
        activePhase = .none
        // Connected: with no phase left, the next check reports it.
        if case .connected = state { return }
        failedState = .oauthFailed("Codex CLI stopped before sign-in finished.")
    }

    // MARK: - Helpers

    private func confirmStep(for kind: PrerequisiteKind) -> ConnectorStep {
        switch kind {
        case .homebrew:
            return .confirmingInstall(
                title: "Install Homebrew",
                body: "Tokenomics needs Homebrew to install Codex. Homebrew is the standard Mac package manager — about 2 minutes to install.",
                commandPreview: "/bin/bash -c \"$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\"",
                footnote: "We'll open Terminal and install Homebrew with your permission. You'll be asked for your password once. This is Homebrew's official installer, straight from brew.sh.",
                skipLabel: "Already have Homebrew? Skip this step"
            )
        case .node:
            return .confirmingInstall(
                title: "Install Node.js",
                body: "Now we'll install Node.js using Homebrew. About 30 seconds, no extra permissions needed.",
                commandPreview: "brew install node",
                footnote: "This is the official Node.js package, straight from Homebrew.",
                skipLabel: "Already have Node.js? Skip this step"
            )
        case .codexCLI:
            return .confirmingInstall(
                title: "Install Codex CLI",
                body: "Tokenomics will install OpenAI's command-line Codex tool. About 30 seconds.",
                commandPreview: "npm install -g @openai/codex",
                footnote: "This is OpenAI's official Codex package, straight from npm.",
                skipLabel: "Already have Codex? Skip this step"
            )
        }
    }
}
