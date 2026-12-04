import Foundation
import AppKit
import os

/// Guided-mode connector for Google's Gemini CLI.
///
/// Flow is parallel to `CodexConnector` — see that file for full architecture notes.
///
/// Gemini specifics vs Codex:
///   - npm package: `@google/gemini-cli`
///   - Auth file: `~/.gemini/oauth_creds.json`
///   - Login trigger: `gemini` (no explicit `login` subcommand — the CLI starts an OAuth
///     flow on first invocation when no creds are found).
///   - Confirm-prompt interception: Gemini prints "Do you want to continue? [Y/n]:" before
///     opening the browser. We park in `.awaitingUserConfirm` so the user's click in
///     Tokenomics' UI — not an auto-answered terminal prompt — is what grants consent.
///     "Reopen browser" relaunches gemini and answers that same question for the user,
///     since they already gave that consent.
///   - Until gemini asks (or prints Google's sign-in link) the step is `.startingSignIn`;
///     if gemini exits before a sign-in is saved, the step becomes a failure.
///
/// Policy note: Tokenomics runs `gemini` as a subprocess (the official CLI auth flow) and
/// reads the local `oauth_creds.json` it produces. No Google backend calls are made directly.
actor GeminiConnector: ProviderConnector {
    nonisolated let id: ProviderId = .gemini
    nonisolated let pipelineKind: ConnectorPipelineKind = .multiStep

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "GeminiConnector")
    private static let npmPackage = "@google/gemini-cli"

    private let provider: any UsageProvider
    private let runner: any ConnectorCommandRunning
    private let system: ConnectorSystem
    /// Writes the auth method gemini needs into `~/.gemini/settings.json`. Injected
    /// so tests never write to the real home folder.
    private let prepareSignIn: @Sendable () -> Void

    // MARK: - Internal state machine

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
        /// Installing the primary Gemini CLI.
        case installingCLI(progress: Double?)
        /// `gemini` is starting; it hasn't asked to open the browser yet.
        case startingSignIn
        /// `gemini` is asking whether to open the browser; waiting for the user's click.
        case awaitingUserConfirm(message: String)
        /// The browser has been opened; waiting for the OAuth flow to complete.
        case awaitingOAuth(code: String?)
    }

    private enum PrerequisiteKind {
        case homebrew, node, geminiCLI

        var displayName: String {
            switch self {
            case .homebrew: return "Homebrew"
            case .node: return "Node.js"
            case .geminiCLI: return "Gemini CLI"
            }
        }

        /// The command the rest of the flow needs from this prerequisite.
        var commandName: String {
            switch self {
            case .homebrew: return "brew"
            case .node: return "npm"
            case .geminiCLI: return "gemini"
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

    /// Closure for writing to the running subprocess's stdin. Captured from
    /// the runner's `RunCLIHandle` after launch, cleared when the process
    /// exits or is cancelled.
    private var pendingStdinWrite: (@Sendable (String) -> Void)?

    /// Bumped on every `launchLogin()` and on cancel. A relaunch stops the previous
    /// `gemini`, and that process's late events must not touch the new one's state.
    private var launchGeneration = 0

    /// Bumped on cancel / retry. An install still finishing in the background checks
    /// it so a cancelled install can't come back later as an error screen.
    private var flowGeneration = 0

    /// Where the user's login shell found a tool after they tapped "Skip this step".
    /// Used ahead of the fixed locations so the rest of the flow uses their copy.
    private var foundBrew: URL?
    private var foundNpm: URL?
    private var foundCLI: URL?

    /// Substring Gemini prints in its TTY-interactive confirm prompt.
    private static let geminiConfirmPromptMarker = "Do you want to continue?"

    /// Copy shown in Tokenomics' confirm pill (`.awaitingUserConfirm`) — rephrases
    /// gemini's terminal prompt for a GUI audience.
    private static let confirmDisplayMessage =
        "Tokenomics will open Google's sign-in page in your browser to connect Gemini. Continue?"

    // MARK: - Init

    init(
        provider: any UsageProvider = GeminiProvider(),
        runner: any ConnectorCommandRunning = GuidedInstallRunner(),
        system: ConnectorSystem = .live,
        prepareSignIn: @escaping @Sendable () -> Void = { GeminiConnector.ensureGeminiAuthSettings() }
    ) {
        self.provider = provider
        self.runner = runner
        self.system = system
        self.prepareSignIn = prepareSignIn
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
        case .startingSignIn, .awaitingUserConfirm, .awaitingOAuth:
            // Peek at the provider — oauth_creds.json may have just appeared.
            let state = await provider.checkConnection()
            guard generation == flowGeneration else { return .detecting }
            if let finished = await finishedSignInStep(state) { return finished }
            return signInStep()
        case .none:
            break
        }

        let state = requiringBinary(await provider.checkConnection())
        guard generation == flowGeneration else { return .detecting }
        // Reentrancy: a tap may have moved the phase while we awaited.
        guard case .none = activePhase, failedState == nil else { return await currentStep() }
        switch state {
        case .connected(let plan):
            return .connected(plan: plan)
        case .notInstalled:
            // Land on the prereq checklist, not the misleading "Sign in with
            // Google" CTA. Kick off the chain async — by the next 1.5s poll
            // tick activePhase will be `.confirmingInstall(...)` for whichever
            // prereq is missing first, and the case at the top returns that step.
            if !didStartDetection {
                didStartDetection = true
                Task { await self.startPrerequisiteChainFromPoll(generation: generation) }
            }
            return .detecting
        case .installedNoAuth, .authExpired, .needsKeychainAccess:
            // Prereqs are all there — only sign-in remains. Still show the
            // "Checking your Mac" interstitial once so the user gets the
            // same coherent flow regardless of what was already installed
            // (Bug B). didStartDetection serves double duty: it prevents
            // the install chain from re-spawning AND prevents this
            // interstitial from looping.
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
        case .awaitingUserConfirm:
            // User tapped "Open browser to sign in" — answer gemini's [Y/n] prompt.
            activePhase = .awaitingOAuth(code: nil)
            pendingStdinWrite?("y\n")
            return
        case .awaitingOAuth:
            // "Reopen browser": the user already agreed to open it, so the relaunched
            // gemini's "open your browser?" question is answered for them.
            await launchLogin(answeringBrowserPrompt: true)
            return
        case .none:
            break
        default:
            return
        }

        let state = requiringBinary(await provider.checkConnection())
        // The check can take seconds; a Back or Cancel meanwhile means the user
        // has left, and `gemini` must not start (it can open the browser).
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
        case .geminiCLI:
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
        case .geminiCLI: foundCLI = found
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
        pendingStdinWrite = nil
        didStartDetection = false
        await runner.cancel()
    }

    // MARK: - Prerequisite chain

    /// Asks only for what's missing: an existing Gemini CLI goes straight to sign-in,
    /// and an existing Node.js doesn't need Homebrew.
    private func startPrerequisiteChain() async {
        if geminiURL() != nil {
            await launchLogin()
            return
        }
        if npmURL() != nil {
            activePhase = .confirmingInstall(.geminiCLI)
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
    private func geminiURL() -> URL? { foundCLI ?? system.cliPath("gemini") }

    private func locate(_ kind: PrerequisiteKind) async -> URL? {
        let fixed: URL?
        switch kind {
        case .homebrew: fixed = system.homebrewPath()
        case .node: fixed = system.npmPath()
        case .geminiCLI: fixed = system.cliPath("gemini")
        }
        if let fixed { return fixed }
        return await system.findInLoginShell(kind.commandName)
    }

    /// The provider counts some leftovers as "installed"; signing in needs the
    /// program itself, so without it we route to the install chain instead of a
    /// "Sign in" button that can't work.
    private func requiringBinary(_ state: ProviderConnectionState) -> ProviderConnectionState {
        switch state {
        case .installedNoAuth, .authExpired, .needsKeychainAccess:
            return geminiURL() != nil ? state : .notInstalled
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
            Self.log.error("npm not found — cannot install Gemini CLI")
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
                    Self.log.info("Gemini CLI installed successfully")
                    guard geminiURL() != nil else {
                        activePhase = .none
                        failedState = .missingPrerequisite("Gemini CLI")
                        return
                    }
                    await launchLogin()
                    return
                case .failed(let reason):
                    Self.log.error("Gemini CLI install failed: \(reason)")
                    activePhase = .none
                    failedState = classifyNpmFailure(reason)
                    return
                }
            }
            endedWithoutResult(generation)
        } catch {
            guard generation == flowGeneration else { return }
            Self.log.error("Gemini CLI install error: \(error.localizedDescription)")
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
        // AppleScript parser errors ("A unknown token can't go after this …")
        // are bugs in Tokenomics, not anything the user can fix. Log the raw
        // text and surface a generic message so users don't see internal
        // gibberish.
        if isLikelyTechnicalError(lower) {
            Self.log.error("Suppressing technical Homebrew error from UI: \(reason, privacy: .public)")
            return .cliInstallFailed("")
        }
        return .cliInstallFailed(reason)
    }

    /// Heuristic: if the error string smells like a parser/syntax/internal
    /// error rather than something a user could recognize and act on, treat
    /// it as a generic install failure.
    private func isLikelyTechnicalError(_ lowercaseReason: String) -> Bool {
        let technicalMarkers = [
            "unknown token", "syntax error", "expected", "applescript",
            "osascript", "nsapplescripterror", "errosacanttellwhat"
        ]
        return technicalMarkers.contains(where: lowercaseReason.contains)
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

    /// What to show while `gemini` is running, for the current phase.
    private func signInStep() -> ConnectorStep {
        switch activePhase {
        case .awaitingUserConfirm(let message): return .awaitingUserConfirm(message: message)
        case .awaitingOAuth(let code): return .awaitingOAuth(code: code)
        default: return .startingSignIn
        }
    }

    /// Non-nil once the sign-in has an outcome the user should see: connected, or a
    /// Google account Gemini CLI no longer accepts (otherwise the screen would keep
    /// waiting for a connection that can't happen).
    private func finishedSignInStep(_ state: ProviderConnectionState) async -> ConnectorStep? {
        switch state {
        case .connected(let plan):
            await stopLogin()
            return .connected(plan: plan)
        case .unavailable(let reason):
            await stopLogin()
            failedState = .unknown(reason)
            return .failed(.unknown(reason))
        default:
            return nil
        }
    }

    /// The sign-in ran the full interactive `gemini`, which otherwise keeps running
    /// (and working in the background) until Tokenomics quits.
    private func stopLogin() async {
        launchGeneration += 1
        activePhase = .none
        pendingStdinWrite = nil
        await runner.cancel()
    }

    /// Starts `gemini`, which begins Google's sign-in when it has no saved login.
    ///
    /// - Parameter answeringBrowserPrompt: True for "Reopen browser": the user has
    ///   already said yes to opening the browser, so gemini's question is answered
    ///   for them instead of being asked again.
    private func launchLogin(answeringBrowserPrompt: Bool = false) async {
        guard let binary = geminiURL() else {
            Self.log.error("gemini binary not found — cannot launch login")
            activePhase = .none
            failedState = .prerequisiteNotFound("Gemini CLI")
            return
        }

        // "Reopen browser" relaunches: stop the previous gemini first so copies don't pile up.
        launchGeneration += 1
        let generation = launchGeneration
        pendingStdinWrite = nil
        activePhase = .startingSignIn
        await runner.cancel()
        guard generation == launchGeneration else { return }

        // ~/.gemini/settings.json must declare an auth method or the CLI exits immediately.
        prepareSignIn()

        do {
            let handle = try await runner.runCommand(executable: binary, args: [])
            guard generation == launchGeneration else { return }
            pendingStdinWrite = handle.writeStdin

            for await event in handle.events {
                guard generation == launchGeneration else { return }
                switch event {
                case .stdout(let line):
                    Self.log.debug("[gemini stdout] \(line)")
                    if line.contains(Self.geminiConfirmPromptMarker) {
                        handleBrowserPrompt(answering: answeringBrowserPrompt, write: handle.writeStdin)
                    }
                case .stderr(let line):
                    Self.log.debug("[gemini stderr] \(line)")
                case .deviceCode(let url, _):
                    // gemini printed Google's sign-in link, which it opens itself:
                    // the browser is on its way, so stop saying "Starting sign-in".
                    // (Other links it prints, like help pages, don't count.)
                    if url.host == "accounts.google.com", case .startingSignIn = activePhase {
                        activePhase = .awaitingOAuth(code: nil)
                    }
                case .exited(let code):
                    Self.log.info("gemini exited with code \(code)")
                    await handleLoginExit(generation: generation)
                }
            }
        } catch {
            guard generation == launchGeneration else { return }
            Self.log.error("gemini login error: \(error.localizedDescription)")
            activePhase = .none
            pendingStdinWrite = nil
            failedState = .oauthFailed("Tokenomics couldn't start Gemini CLI. Try again.")
        }
    }

    private func handleBrowserPrompt(answering: Bool, write: @Sendable (String) -> Void) {
        if answering {
            activePhase = .awaitingOAuth(code: nil)
            write("y\n")
        } else if case .startingSignIn = activePhase {
            activePhase = .awaitingUserConfirm(message: Self.confirmDisplayMessage)
        }
    }

    /// gemini keeps running after a successful sign-in, so an exit while we're
    /// still waiting means the sign-in can't finish (no Node.js, a non-interactive
    /// session, a Google error). Say so rather than waiting on a dead process.
    private func handleLoginExit(generation: Int) async {
        pendingStdinWrite = nil
        let state = await provider.checkConnection()
        guard generation == launchGeneration else { return }
        switch state {
        case .connected:
            // The next poll reports it.
            return
        case .unavailable(let reason):
            activePhase = .none
            failedState = .unknown(reason)
        default:
            activePhase = .none
            failedState = .oauthFailed("Gemini CLI stopped before sign-in finished.")
        }
    }

    /// Writes the minimum settings.json needed for `gemini` to attempt OAuth
    /// when launched without a TTY. Preserves any existing keys the user may
    /// already have set; only adds `security.auth.selectedType` if absent.
    nonisolated static func ensureGeminiAuthSettings() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let dir = home.appendingPathComponent(".gemini")
        let file = dir.appendingPathComponent("settings.json")
        let fm = FileManager.default

        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        } catch {
            Self.log.error("Failed to create ~/.gemini: \(error.localizedDescription)")
            return
        }

        var root: [String: Any] = [:]
        if let data = try? Data(contentsOf: file),
           let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            root = parsed
        }

        var security = root["security"] as? [String: Any] ?? [:]
        var auth = security["auth"] as? [String: Any] ?? [:]
        let existing = auth["selectedType"] as? String
        if existing == nil || existing?.isEmpty == true {
            auth["selectedType"] = "oauth-personal"
            security["auth"] = auth
            root["security"] = security

            do {
                let data = try JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted])
                try data.write(to: file, options: [.atomic])
                Self.log.info("Wrote default oauth-personal auth method to \(file.path)")
            } catch {
                Self.log.error("Failed to write ~/.gemini/settings.json: \(error.localizedDescription)")
            }
        }
    }

    // MARK: - Helpers

    private func confirmStep(for kind: PrerequisiteKind) -> ConnectorStep {
        switch kind {
        case .homebrew:
            return .confirmingInstall(
                title: "Install Homebrew",
                body: "Tokenomics needs Homebrew to install Gemini. Homebrew is the standard Mac package manager — about 2 minutes to install.",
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
        case .geminiCLI:
            return .confirmingInstall(
                title: "Install Gemini CLI",
                body: "Tokenomics will install Google's command-line Gemini tool. About 30 seconds.",
                commandPreview: "npm install -g @google/gemini-cli",
                footnote: "This is Google's official Gemini CLI package, straight from npm.",
                skipLabel: "Already have Gemini CLI? Skip this step"
            )
        }
    }

    private func classifyNpmFailure(_ reason: String) -> ConnectorError {
        if reason.hasPrefix("EACCES:") {
            let path = String(reason.dropFirst("EACCES:".count))
            return .permissionDenied(path: path)
        }
        return .cliInstallFailed(reason)
    }

    @MainActor
    private func openOnMain(_ url: URL) {
        NSWorkspace.shared.open(url)
    }
}
