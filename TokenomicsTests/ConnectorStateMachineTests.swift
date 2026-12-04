import XCTest
@testable import Tokenomics

// MARK: - Test doubles

/// Provider whose connection state the test sets directly.
private actor FakeProvider: UsageProvider {
    let id: ProviderId
    let pollInterval: TimeInterval = 60
    private var state: ProviderConnectionState

    init(_ id: ProviderId, state: ProviderConnectionState) {
        self.id = id
        self.state = state
    }

    func set(_ state: ProviderConnectionState) { self.state = state }
    func checkConnection() async -> ProviderConnectionState { state }
    func fetchUsage() async throws -> ProviderUsageSnapshot { throw AppError.notAuthenticated }
}

/// Records what a connector asked of the Mac.
private final class SystemRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var _terminalCommands: [String] = []
    private var _openedURLs: [URL] = []
    private var _stdin: [Int: [String]] = [:]

    var terminalCommands: [String] { lock.withLock { _terminalCommands } }
    var openedURLs: [URL] { lock.withLock { _openedURLs } }
    func stdin(launch: Int) -> [String] { lock.withLock { _stdin[launch] ?? [] } }

    func recordTerminal(_ command: String) { lock.withLock { _terminalCommands.append(command) } }
    func recordURL(_ url: URL) { lock.withLock { _openedURLs.append(url) } }
    func recordStdin(_ text: String, launch: Int) { lock.withLock { _stdin[launch, default: []].append(text) } }
}

/// Holds async callers until the test opens it.
private final class Gate: @unchecked Sendable {
    private let lock = NSLock()
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        await withCheckedContinuation { continuation in
            let resumeNow = lock.withLock { () -> Bool in
                if isOpen { return true }
                waiters.append(continuation)
                return false
            }
            if resumeNow { continuation.resume() }
        }
    }

    func open() {
        let pending = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
            isOpen = true
            defer { waiters = [] }
            return waiters
        }
        pending.forEach { $0.resume() }
    }
}

/// Runner whose install and sign-in event streams the test drives. Like the real
/// runner, a cancelled install's stream just ends, and a cancelled command
/// reports that it exited.
private actor FakeRunner: ConnectorCommandRunning {
    private(set) var launches: [(executable: URL, args: [String])] = []
    private var runContinuations: [AsyncStream<RunEvent>.Continuation] = []
    private var installContinuation: AsyncStream<InstallEvent>.Continuation?
    private(set) var installsStarted = 0
    let recorder: SystemRecorder
    /// The real runner ends a cancelled install's stream silently. Connectors must
    /// also survive a runner that reports the killed install as failed (as the
    /// runner once did), so tests can ask for that instead.
    private let cancelledInstallsReportFailure: Bool

    init(recorder: SystemRecorder, cancelledInstallsReportFailure: Bool = false) {
        self.recorder = recorder
        self.cancelledInstallsReportFailure = cancelledInstallsReportFailure
    }

    func cancel() {
        if cancelledInstallsReportFailure {
            installContinuation?.yield(.failed("npm ERR! signal SIGTERM"))
        }
        installContinuation?.finish()
        installContinuation = nil
        for continuation in runContinuations {
            continuation.yield(.exited(15))
            continuation.finish()
        }
        runContinuations = []
    }

    func runCommand(executable: URL, args: [String], extraEnv: [String: String]?) -> RunCLIHandle {
        launches.append((executable, args))
        let launch = launches.count - 1
        let (stream, continuation) = AsyncStream<RunEvent>.makeStream()
        runContinuations.append(continuation)
        let recorder = recorder
        return RunCLIHandle(events: stream, writeStdin: { recorder.recordStdin($0, launch: launch) })
    }

    /// Sends an event from the most recently launched command.
    func emit(_ event: RunEvent) {
        runContinuations.last?.yield(event)
        if case .exited = event {
            runContinuations.last?.finish()
            runContinuations.removeLast()
        }
    }

    func emitInstall(_ event: InstallEvent) { installContinuation?.yield(event) }

    func installNpmPackage(npmPath: URL, package: String) -> AsyncStream<InstallEvent> { makeInstallStream() }
    func installViaHomebrew(brewPath: URL, formula: String, isCask: Bool) -> AsyncStream<InstallEvent> { makeInstallStream() }
    func installHomebrew() -> AsyncStream<InstallEvent> { makeInstallStream() }
    func installClaudeCodeNative() -> AsyncStream<InstallEvent> { makeInstallStream() }
    func clearNpmCache() {}

    private func makeInstallStream() -> AsyncStream<InstallEvent> {
        installsStarted += 1
        let (stream, continuation) = AsyncStream<InstallEvent>.makeStream()
        installContinuation = continuation
        return stream
    }
}

private let fakeBin = URL(fileURLWithPath: "/fake/bin")
private func tool(_ name: String) -> URL { fakeBin.appendingPathComponent(name) }

private func makeSystem(
    recorder: SystemRecorder,
    installed: Set<String> = [],
    inLoginShell: Set<String> = [],
    terminalGate: Gate? = nil,
    terminalResult: GuidedInstallRunner.TerminalLaunchResult = .opened,
    claudeVersion: String? = "2.1.334 (Claude Code)",
    versionGate: Gate? = nil,
    executables: Set<String> = []
) -> ConnectorSystem {
    ConnectorSystem(
        homebrewPath: { installed.contains("brew") ? tool("brew") : nil },
        npmPath: { installed.contains("npm") ? tool("npm") : nil },
        ghPath: { installed.contains("gh") ? tool("gh") : nil },
        claudePath: { installed.contains("claude") ? tool("claude") : nil },
        cliPath: { installed.contains($0) ? tool($0) : nil },
        findInLoginShell: { inLoginShell.contains($0) ? URL(fileURLWithPath: "/shell/bin/\($0)") : nil },
        openTerminal: { command in
            recorder.recordTerminal(command)
            await terminalGate?.wait()
            return terminalResult
        },
        openURL: { recorder.recordURL($0) },
        toolVersion: { _ in
            await versionGate?.wait()
            return claudeVersion
        },
        isExecutable: { executables.contains($0.path) }
    )
}

/// Polls until `condition` holds (connectors move on in background tasks).
private func eventually(
    _ description: String,
    timeout: TimeInterval = 2,
    _ condition: () async -> Bool
) async {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if await condition() { return }
        try? await Task.sleep(for: .milliseconds(10))
    }
    XCTFail("Timed out waiting for: \(description)")
}

/// Title of a `.confirmingInstall` step, or nil for any other step.
private func confirmTitle(_ step: ConnectorStep) -> String? {
    if case .confirmingInstall(let title, _, _, _, _, _, _) = step { return title }
    return nil
}

private let geminiPrompt = "Opening authentication page in your browser. Do you want to continue? [Y/n]: "
private let geminiConfirmCopy = "Tokenomics will open Google's sign-in page in your browser to connect Gemini. Continue?"

// MARK: - Gemini

final class GeminiConnectorStateTests: XCTestCase {
    private func makeConnector(
        state: ProviderConnectionState,
        installed: Set<String> = [],
        inLoginShell: Set<String> = [],
        executables: Set<String> = [],
        cancelledInstallsReportFailure: Bool = false
    ) -> (GeminiConnector, FakeRunner, FakeProvider, SystemRecorder) {
        let recorder = SystemRecorder()
        let runner = FakeRunner(recorder: recorder, cancelledInstallsReportFailure: cancelledInstallsReportFailure)
        let provider = FakeProvider(.gemini, state: state)
        let connector = GeminiConnector(
            provider: provider,
            runner: runner,
            system: makeSystem(
                recorder: recorder, installed: installed, inLoginShell: inLoginShell, executables: executables),
            prepareSignIn: {}
        )
        return (connector, runner, provider, recorder)
    }

    func testSkipWithNothingInstalledSaysItCouldNotBeFound() async {
        let (connector, _, _, _) = makeConnector(state: .notInstalled)
        await connector.performPrimaryAction()
        guard case .confirmingInstall(let title, _, _, _, _, _, _) = await connector.currentStep() else {
            return XCTFail("Expected the Homebrew install step")
        }
        XCTAssertEqual(title, "Install Homebrew")

        await connector.skipInstall()

        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.prerequisiteNotFound("Homebrew")))
    }

    func testNodeAlreadyInstalledDoesNotAskForHomebrew() async {
        let (connector, _, _, _) = makeConnector(state: .notInstalled, installed: ["npm"])
        await connector.performPrimaryAction()
        guard case .confirmingInstall(let title, _, _, _, _, _, _) = await connector.currentStep() else {
            return XCTFail("Expected an install step")
        }
        XCTAssertEqual(title, "Install Gemini CLI")
    }

    func testSkipFindsCLIThroughLoginShellAndSignsInWithIt() async {
        let (connector, runner, _, _) = makeConnector(
            state: .notInstalled, installed: ["brew", "npm"], inLoginShell: ["gemini"])
        await connector.performPrimaryAction()

        let skip = Task { await connector.skipInstall() }
        await eventually("gemini launched") { await runner.launches.count == 1 }
        let launched = await runner.launches.first?.executable
        XCTAssertEqual(launched, URL(fileURLWithPath: "/shell/bin/gemini"))

        await connector.cancel()
        await skip.value
    }

    func testStartingSignInDoesNotClaimTheBrowserIsOpen() async {
        let (connector, runner, _, _) = makeConnector(state: .installedNoAuth, installed: ["gemini"])
        let launch = Task { await connector.performPrimaryAction() }
        await eventually("gemini launched") { await runner.launches.count == 1 }

        let step = await connector.currentStep()
        XCTAssertEqual(step, .startingSignIn)

        await connector.cancel()
        await launch.value
    }

    func testExitWithoutSignInShowsFailure() async {
        let (connector, runner, _, _) = makeConnector(state: .installedNoAuth, installed: ["gemini"])
        let launch = Task { await connector.performPrimaryAction() }
        await eventually("gemini launched") { await runner.launches.count == 1 }

        await runner.emit(.stderr("Manual authorization is required but the current session is non-interactive."))
        await runner.emit(.exited(41))
        await launch.value

        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.oauthFailed("Gemini CLI stopped before sign-in finished.")))
    }

    func testReopenBrowserAnswersTheBrowserQuestionForTheUser() async {
        let (connector, runner, _, recorder) = makeConnector(state: .installedNoAuth, installed: ["gemini"])
        let firstLaunch = Task { await connector.performPrimaryAction() }
        await eventually("gemini launched") { await runner.launches.count == 1 }

        await runner.emit(.stdout(geminiPrompt))
        await eventually("asks the user first") {
            await connector.currentStep() == .awaitingUserConfirm(message: geminiConfirmCopy)
        }
        await connector.performPrimaryAction()  // "Open browser to sign in"
        XCTAssertEqual(recorder.stdin(launch: 0), ["y\n"])
        let afterConsent = await connector.currentStep()
        XCTAssertEqual(afterConsent, .awaitingOAuth(code: nil))

        let relaunch = Task { await connector.performPrimaryAction() }  // "Reopen browser"
        await eventually("gemini relaunched") { await runner.launches.count == 2 }
        await runner.emit(.stdout(geminiPrompt))
        await eventually("answered on the user's behalf") { recorder.stdin(launch: 1) == ["y\n"] }

        let afterReopen = await connector.currentStep()
        XCTAssertEqual(afterReopen, .awaitingOAuth(code: nil))

        await connector.cancel()
        await firstLaunch.value
        await relaunch.value
    }

    func testPersonalGoogleAccountAfterSignInIsShownNotWaitedOn() async {
        let (connector, runner, provider, _) = makeConnector(state: .installedNoAuth, installed: ["gemini"])
        let launch = Task { await connector.performPrimaryAction() }
        await eventually("gemini launched") { await runner.launches.count == 1 }
        await runner.emit(.stdout(geminiPrompt))
        await eventually("prompt") { await connector.currentStep() != .startingSignIn }
        await connector.performPrimaryAction()

        let reason = "Personal Google accounts no longer work with Gemini CLI"
        await provider.set(.unavailable(reason: reason))

        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.unknown(reason)))
        await launch.value
    }

    func testCancelledInstallStaysCancelled() async {
        // Silent end (what the real runner does), then a runner that reports `.failed`.
        for reportsFailure in [false, true] {
            let (connector, runner, _, _) = makeConnector(
                state: .notInstalled, installed: ["brew", "npm"], cancelledInstallsReportFailure: reportsFailure)
            await connector.performPrimaryAction()
            let install = Task { await connector.confirmInstall() }
            await eventually("install started") { await runner.installsStarted == 1 }

            await connector.cancel()
            await install.value

            let step = await connector.currentStep()
            if case .failed = step { XCTFail("A cancelled install came back as \(step) (reportsFailure: \(reportsFailure))") }
        }
    }

    /// Homebrew found through the login shell (e.g. `~/homebrew/bin/brew`) puts npm
    /// next to itself; the flow used to look only in the usual places and ask to
    /// install Node.js again, forever.
    func testNodeFromAHomebrewOutsideTheUsualPlacesIsFound() async {
        let (connector, runner, _, _) = makeConnector(
            state: .notInstalled, inLoginShell: ["brew"], executables: ["/shell/bin/npm"])
        await connector.performPrimaryAction()
        await connector.skipInstall()  // "Already have Homebrew?"
        let nodeStep = await connector.currentStep()
        XCTAssertEqual(confirmTitle(nodeStep), "Install Node.js")

        let install = Task { await connector.confirmInstall() }
        await eventually("install started") { await runner.installsStarted == 1 }
        await runner.emitInstall(.completed)
        await install.value

        let next = await connector.currentStep()
        XCTAssertEqual(confirmTitle(next), "Install Gemini CLI")
    }

    func testNodeThatCannotBeFoundAfterInstallingSaysSoInsteadOfAskingAgain() async {
        let (connector, runner, _, _) = makeConnector(state: .notInstalled, inLoginShell: ["brew"])
        await connector.performPrimaryAction()
        await connector.skipInstall()
        let install = Task { await connector.confirmInstall() }
        await eventually("install started") { await runner.installsStarted == 1 }
        await runner.emitInstall(.completed)
        await install.value

        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.missingPrerequisite("Node.js")))
    }

    func testBinaryMissingRoutesToInstallInsteadOfDoingNothing() async {
        // The provider thinks Gemini is installed but the program isn't where we look.
        let (connector, runner, _, _) = makeConnector(state: .installedNoAuth, installed: ["brew", "npm"])
        await connector.performPrimaryAction()
        guard case .confirmingInstall(let title, _, _, _, _, _, _) = await connector.currentStep() else {
            return XCTFail("Expected the install step")
        }
        XCTAssertEqual(title, "Install Gemini CLI")
        let launches = await runner.launches.count
        XCTAssertEqual(launches, 0)
    }
}

// MARK: - Codex

final class CodexConnectorStateTests: XCTestCase {
    private let signInLink = URL(string: "https://auth.openai.com/oauth/authorize?response_type=code&state=AB-CDEF-1234")!

    private func makeConnector(
        state: ProviderConnectionState,
        installed: Set<String> = [],
        inLoginShell: Set<String> = [],
        executables: Set<String> = [],
        cancelledInstallsReportFailure: Bool = false
    ) -> (CodexConnector, FakeRunner, FakeProvider, SystemRecorder) {
        let recorder = SystemRecorder()
        let runner = FakeRunner(recorder: recorder, cancelledInstallsReportFailure: cancelledInstallsReportFailure)
        let provider = FakeProvider(.codex, state: state)
        let connector = CodexConnector(
            provider: provider, runner: runner,
            system: makeSystem(
                recorder: recorder, installed: installed, inLoginShell: inLoginShell, executables: executables))
        return (connector, runner, provider, recorder)
    }

    func testSignInLinkDoesNotOpenASecondBrowserTab() async {
        let (connector, runner, _, recorder) = makeConnector(state: .installedNoAuth, installed: ["codex"])
        let launch = Task { await connector.performPrimaryAction() }
        await eventually("codex launched") { await runner.launches.count == 1 }
        let startingStep = await connector.currentStep()
        XCTAssertEqual(startingStep, .startingSignIn)

        await runner.emit(.deviceCode(url: signInLink, code: "AB-CDEF"))
        await eventually("waiting on the browser") { await connector.currentStep() == .awaitingOAuth(code: nil) }
        XCTAssertTrue(recorder.openedURLs.isEmpty, "codex login opens the browser itself")

        // "Reopen browser" shows the same page again instead of starting another login.
        await connector.performPrimaryAction()
        XCTAssertEqual(recorder.openedURLs, [signInLink])
        let launches = await runner.launches.count
        XCTAssertEqual(launches, 1)

        await connector.cancel()
        await launch.value
    }

    func testExitWithoutSignInShowsFailure() async {
        let (connector, runner, _, _) = makeConnector(state: .installedNoAuth, installed: ["codex"])
        let launch = Task { await connector.performPrimaryAction() }
        await eventually("codex launched") { await runner.launches.count == 1 }
        await runner.emit(.exited(1))
        await launch.value

        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.oauthFailed("Codex CLI stopped before sign-in finished.")))
    }

    func testExitAfterSignInConnects() async {
        let (connector, runner, provider, _) = makeConnector(state: .installedNoAuth, installed: ["codex"])
        let launch = Task { await connector.performPrimaryAction() }
        await eventually("codex launched") { await runner.launches.count == 1 }
        await provider.set(.connected(plan: "Plus"))
        await runner.emit(.exited(0))
        await launch.value

        let step = await connector.currentStep()
        XCTAssertEqual(step, .connected(plan: "Plus"))
    }

    /// Right after `codex login` exits successfully the screen still says "Reopen
    /// browser" until the next poll. A tap then started a second login, which kept
    /// running after the flow connected.
    func testReopenRightAfterASuccessfulExitDoesNotStartASecondLogin() async {
        let (connector, runner, provider, _) = makeConnector(state: .installedNoAuth, installed: ["codex"])
        let launch = Task { await connector.performPrimaryAction() }
        await eventually("codex launched") { await runner.launches.count == 1 }
        await runner.emit(.deviceCode(url: signInLink, code: nil))
        await eventually("waiting on the browser") { await connector.currentStep() == .awaitingOAuth(code: nil) }

        await provider.set(.connected(plan: "Plus"))
        await runner.emit(.exited(0))
        await launch.value

        let reopen = Task { await connector.performPrimaryAction() }  // "Reopen browser"
        try? await Task.sleep(for: .milliseconds(100))
        let launches = await runner.launches.count
        XCTAssertEqual(launches, 1, "a second codex login started")
        let step = await connector.currentStep()
        XCTAssertEqual(step, .connected(plan: "Plus"))

        await connector.cancel()
        await reopen.value
    }

    func testNodeFromAHomebrewOutsideTheUsualPlacesIsFound() async {
        let (connector, runner, _, _) = makeConnector(
            state: .notInstalled, inLoginShell: ["brew"], executables: ["/shell/bin/npm"])
        await connector.performPrimaryAction()
        await connector.skipInstall()  // "Already have Homebrew?"
        let nodeStep = await connector.currentStep()
        XCTAssertEqual(confirmTitle(nodeStep), "Install Node.js")

        let install = Task { await connector.confirmInstall() }
        await eventually("install started") { await runner.installsStarted == 1 }
        await runner.emitInstall(.completed)
        await install.value

        let next = await connector.currentStep()
        XCTAssertEqual(confirmTitle(next), "Install Codex CLI")
    }

    func testNodeThatCannotBeFoundAfterInstallingSaysSoInsteadOfAskingAgain() async {
        let (connector, runner, _, _) = makeConnector(state: .notInstalled, inLoginShell: ["brew"])
        await connector.performPrimaryAction()
        await connector.skipInstall()
        let install = Task { await connector.confirmInstall() }
        await eventually("install started") { await runner.installsStarted == 1 }
        await runner.emitInstall(.completed)
        await install.value

        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.missingPrerequisite("Node.js")))
    }

    func testLeftoverCodexFolderWithoutProgramGoesToInstall() async {
        let (connector, runner, _, _) = makeConnector(state: .installedNoAuth, installed: ["brew", "npm"])
        await connector.performPrimaryAction()
        guard case .confirmingInstall(let title, _, _, _, _, _, _) = await connector.currentStep() else {
            return XCTFail("Expected the install step")
        }
        XCTAssertEqual(title, "Install Codex CLI")
        let launches = await runner.launches.count
        XCTAssertEqual(launches, 0)
    }

    func testSkipWithNothingInstalledSaysItCouldNotBeFound() async {
        let (connector, _, _, _) = makeConnector(state: .notInstalled, installed: ["brew"])
        await connector.performPrimaryAction()
        await connector.skipInstall()  // "Already have Node.js?"
        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.prerequisiteNotFound("Node.js")))
    }

    func testCancelledInstallStaysCancelled() async {
        for reportsFailure in [false, true] {
            let (connector, runner, _, _) = makeConnector(
                state: .notInstalled, installed: ["brew", "npm"], cancelledInstallsReportFailure: reportsFailure)
            await connector.performPrimaryAction()
            let install = Task { await connector.confirmInstall() }
            await eventually("install started") { await runner.installsStarted == 1 }
            await connector.cancel()
            await install.value

            let step = await connector.currentStep()
            if case .failed = step { XCTFail("A cancelled install came back as \(step) (reportsFailure: \(reportsFailure))") }
        }
    }
}

// MARK: - Copilot

final class CopilotConnectorStateTests: XCTestCase {
    private let devicePage = URL(string: "https://github.com/login/device")!

    private func makeConnector(
        state: ProviderConnectionState,
        installed: Set<String> = [],
        inLoginShell: Set<String> = [],
        executables: Set<String> = []
    ) -> (CopilotConnector, FakeRunner, FakeProvider, SystemRecorder) {
        let recorder = SystemRecorder()
        let runner = FakeRunner(recorder: recorder)
        let provider = FakeProvider(.copilot, state: state)
        let connector = CopilotConnector(
            provider: provider, runner: runner,
            system: makeSystem(
                recorder: recorder, installed: installed, inLoginShell: inLoginShell, executables: executables))
        return (connector, runner, provider, recorder)
    }

    func testDeviceCodeOpensTheBrowserOnceAndReopenKeepsTheCode() async {
        let (connector, runner, _, recorder) = makeConnector(state: .installedNoAuth, installed: ["gh"])
        let launch = Task { await connector.performPrimaryAction() }
        await eventually("gh launched") { await runner.launches.count == 1 }

        await runner.emit(.deviceCode(url: devicePage, code: "07D6-E255"))
        await eventually("code shown") { await connector.currentStep() == .awaitingOAuth(code: "07D6-E255") }
        XCTAssertEqual(recorder.openedURLs, [devicePage])

        await connector.performPrimaryAction()  // "Reopen browser"
        XCTAssertEqual(recorder.openedURLs, [devicePage, devicePage])
        let launches = await runner.launches.count
        XCTAssertEqual(launches, 1, "Reopening must not start a new login with a new code")

        await connector.cancel()
        await launch.value
    }

    func testSignedInWithoutCopilotSaysSo() async {
        let (connector, runner, _, _) = makeConnector(state: .installedNoAuth, installed: ["gh"])
        let launch = Task { await connector.performPrimaryAction() }
        await eventually("gh launched") { await runner.launches.count == 1 }
        await runner.emit(.exited(0))
        await launch.value

        guard case .failed(.oauthFailed(let detail)) = await connector.currentStep() else {
            return XCTFail("Expected a sign-in failure")
        }
        XCTAssertTrue(detail.contains("Copilot"))
    }

    func testSkipWithNothingInstalledSaysItCouldNotBeFound() async {
        let (connector, _, _, _) = makeConnector(state: .notInstalled, installed: ["brew"])
        await connector.performPrimaryAction()
        await connector.skipInstall()  // "Already have gh?"
        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.prerequisiteNotFound("GitHub CLI")))
    }

    /// With nothing installed the flow said "Sign in with GitHub", and the button
    /// then led to "Install Homebrew". It now goes to the install steps itself.
    func testNothingInstalledGoesStraightToTheInstallSteps() async {
        let (connector, runner, _, _) = makeConnector(state: .notInstalled)
        let first = await connector.currentStep()
        XCTAssertEqual(first, .detecting)
        await eventually("Install Homebrew shown") {
            confirmTitle(await connector.currentStep()) == "Install Homebrew"
        }
        let launches = await runner.launches.count
        XCTAssertEqual(launches, 0)
    }

    func testHomebrewWithoutGhGoesStraightToInstallingGh() async {
        let (connector, _, _, _) = makeConnector(state: .notInstalled, installed: ["brew"])
        _ = await connector.currentStep()
        await eventually("Install GitHub CLI shown") {
            confirmTitle(await connector.currentStep()) == "Install GitHub CLI"
        }
    }

    func testReopenRightAfterASuccessfulExitDoesNotStartASecondLogin() async {
        let (connector, runner, provider, recorder) = makeConnector(state: .installedNoAuth, installed: ["gh"])
        let launch = Task { await connector.performPrimaryAction() }
        await eventually("gh launched") { await runner.launches.count == 1 }
        await runner.emit(.deviceCode(url: devicePage, code: "07D6-E255"))
        await eventually("code shown") { await connector.currentStep() == .awaitingOAuth(code: "07D6-E255") }

        await provider.set(.connected(plan: "Pro"))
        await runner.emit(.exited(0))
        await launch.value

        let reopen = Task { await connector.performPrimaryAction() }  // "Reopen browser"
        try? await Task.sleep(for: .milliseconds(100))
        let launches = await runner.launches.count
        XCTAssertEqual(launches, 1, "a second gh auth login started")
        XCTAssertEqual(recorder.openedURLs, [devicePage])
        let step = await connector.currentStep()
        XCTAssertEqual(step, .connected(plan: "Pro"))

        await connector.cancel()
        await reopen.value
    }

    func testGhFromAHomebrewOutsideTheUsualPlacesIsUsed() async {
        let (connector, runner, _, _) = makeConnector(
            state: .notInstalled, inLoginShell: ["brew"], executables: ["/shell/bin/gh"])
        await connector.performPrimaryAction()
        await connector.skipInstall()  // "Already have Homebrew?"
        let ghStep = await connector.currentStep()
        XCTAssertEqual(confirmTitle(ghStep), "Install GitHub CLI")

        let install = Task { await connector.confirmInstall() }
        await eventually("install started") { await runner.installsStarted == 1 }
        await runner.emitInstall(.completed)
        await eventually("gh sign-in started") { await runner.launches.count == 1 }
        let launched = await runner.launches.first?.executable
        XCTAssertEqual(launched, URL(fileURLWithPath: "/shell/bin/gh"))

        await connector.cancel()
        await install.value
    }
}

// MARK: - Claude

final class ClaudeConnectorStateTests: XCTestCase {
    private func makeConnector(
        state: ProviderConnectionState,
        installed: Set<String> = [],
        inLoginShell: Set<String> = [],
        terminalGate: Gate? = nil,
        terminalResult: GuidedInstallRunner.TerminalLaunchResult = .opened,
        version: String? = "2.1.334 (Claude Code)",
        versionGate: Gate? = nil,
        cancelledInstallsReportFailure: Bool = false
    ) -> (ClaudeConnector, FakeRunner, SystemRecorder) {
        let recorder = SystemRecorder()
        let runner = FakeRunner(recorder: recorder, cancelledInstallsReportFailure: cancelledInstallsReportFailure)
        let connector = ClaudeConnector(
            provider: FakeProvider(.claude, state: state),
            runner: runner,
            system: makeSystem(
                recorder: recorder, installed: installed, inLoginShell: inLoginShell,
                terminalGate: terminalGate, terminalResult: terminalResult,
                claudeVersion: version, versionGate: versionGate),
            updateShellPath: {}
        )
        return (connector, runner, recorder)
    }

    func testDoubleTapOnOpenTerminalOpensOneWindow() async {
        let gate = Gate()  // macOS's "control Terminal" prompt is still up
        let (connector, _, recorder) = makeConnector(state: .installedNoAuth, installed: ["claude"], terminalGate: gate)
        await connector.performPrimaryAction()  // → sign-in preview

        let first = Task { await connector.advancePreview() }
        await eventually("Terminal requested") { recorder.terminalCommands.count == 1 }
        guard case .awaitingExternalAuth(let headline, _, _, _, let reopen) = await connector.currentStep() else {
            return XCTFail("Expected the opening-Terminal step")
        }
        XCTAssertEqual(headline, "Opening Terminal…")
        XCTAssertNil(reopen)

        await connector.advancePreview()  // second tap
        gate.open()
        await first.value

        XCTAssertEqual(recorder.terminalCommands, ["'/fake/bin/claude' auth login"])
        guard case .awaitingExternalAuth(_, _, _, _, let reopenLabel) = await connector.currentStep() else {
            return XCTFail("Expected the waiting step")
        }
        XCTAssertEqual(reopenLabel, "Open Terminal again")

        await connector.performPrimaryAction()  // "Open Terminal again"
        XCTAssertEqual(recorder.terminalCommands.count, 2)
    }

    func testTerminalThatFailsToOpenIsShown() async {
        let (connector, _, _) = makeConnector(
            state: .installedNoAuth, installed: ["claude"], terminalResult: .failed("Terminal got an error"))
        await connector.performPrimaryAction()
        await connector.advancePreview()
        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.oauthFailed("Tokenomics couldn't open Terminal.")))
    }

    func testSkipWithNoClaudeAnywhereDoesNotOpenTerminal() async {
        let (connector, _, recorder) = makeConnector(state: .notInstalled)
        await connector.performPrimaryAction()  // → install step
        await connector.skipInstall()
        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.prerequisiteNotFound("Claude Code")))
        XCTAssertTrue(recorder.terminalCommands.isEmpty)
    }

    func testSkipUsesClaudeFoundThroughLoginShell() async {
        let (connector, _, recorder) = makeConnector(state: .notInstalled, inLoginShell: ["claude"])
        await connector.performPrimaryAction()
        await connector.skipInstall()
        guard case .previewExternalSteps = await connector.currentStep() else {
            return XCTFail("Expected the sign-in preview")
        }
        await connector.advancePreview()
        XCTAssertEqual(recorder.terminalCommands, ["'/shell/bin/claude' auth login"])
    }

    func testOldClaudeCodeSignsInThroughItsSetupInstead() async {
        let (connector, _, recorder) = makeConnector(
            state: .installedNoAuth, installed: ["claude"], version: "2.1.40 (Claude Code)")
        await connector.performPrimaryAction()
        guard case .previewExternalSteps(_, let body, _, _, _, _, _) = await connector.currentStep() else {
            return XCTFail("Expected the sign-in preview")
        }
        XCTAssertTrue(body.contains("as part of its setup"))
        await connector.advancePreview()
        XCTAssertEqual(recorder.terminalCommands, ["'/fake/bin/claude'"])
    }

    /// "Sign in again" on the keychain step waits for `claude --version`. Polls
    /// during that wait put the keychain step back on screen.
    func testSignInAgainFromTheKeychainStepDoesNotBounceBack() async {
        let gate = Gate()  // `claude --version` hasn't answered yet
        let (connector, _, _) = makeConnector(state: .needsKeychainAccess, installed: ["claude"], versionGate: gate)
        let keychainStep = await connector.currentStep()
        XCTAssertEqual(confirmTitle(keychainStep), "Allow keychain access")

        let signIn = Task { await connector.skipInstall() }  // "Sign in again"
        await eventually("checking while the version is read") { await connector.currentStep() == .detecting }
        let stillChecking = await connector.currentStep()
        XCTAssertEqual(stillChecking, .detecting)

        gate.open()
        await signIn.value
        guard case .previewExternalSteps(let headline, _, _, _, _, _, _) = await connector.currentStep() else {
            return XCTFail("Expected the sign-in preview")
        }
        XCTAssertEqual(headline, "Sign in to Claude Code again")
    }

    func testSignInButtonShowsProgressWhileTheVersionIsRead() async {
        let gate = Gate()
        let (connector, _, _) = makeConnector(state: .installedNoAuth, installed: ["claude"], versionGate: gate)
        _ = await connector.currentStep()  // "Checking your Mac" once
        let needsAction = await connector.currentStep()
        XCTAssertEqual(needsAction, .needsAction)

        let signIn = Task { await connector.performPrimaryAction() }  // "Sign in with Anthropic"
        await eventually("checking while the version is read") { await connector.currentStep() == .detecting }

        gate.open()
        await signIn.value
        guard case .previewExternalSteps = await connector.currentStep() else {
            return XCTFail("Expected the sign-in preview")
        }
    }

    func testAuthLoginVersionCheck() {
        XCTAssertTrue(ClaudeConnector.supportsAuthLogin(versionLine: "2.1.334 (Claude Code)"))
        XCTAssertTrue(ClaudeConnector.supportsAuthLogin(versionLine: "2.1.41 (Claude Code)"))
        XCTAssertTrue(ClaudeConnector.supportsAuthLogin(versionLine: "3.0.0"))
        XCTAssertFalse(ClaudeConnector.supportsAuthLogin(versionLine: "2.1.40 (Claude Code)"))
        XCTAssertFalse(ClaudeConnector.supportsAuthLogin(versionLine: "1.0.120 (Claude Code)"))
        XCTAssertFalse(ClaudeConnector.supportsAuthLogin(versionLine: "2.0"))
        // Unreadable output: assume current, since Tokenomics installs the latest.
        XCTAssertTrue(ClaudeConnector.supportsAuthLogin(versionLine: nil))
        XCTAssertTrue(ClaudeConnector.supportsAuthLogin(versionLine: "claude: command not found"))
    }

    func testCancelledInstallStaysCancelled() async {
        for reportsFailure in [false, true] {
            let (connector, runner, _) = makeConnector(
                state: .notInstalled, cancelledInstallsReportFailure: reportsFailure)
            await connector.performPrimaryAction()
            let install = Task { await connector.confirmInstall() }
            await eventually("install started") { await runner.installsStarted == 1 }
            await connector.cancel()
            await install.value

            let step = await connector.currentStep()
            if case .failed = step { XCTFail("A cancelled install came back as \(step) (reportsFailure: \(reportsFailure))") }
        }
    }

    func testInstallFailureIsShown() async {
        let (connector, runner, _) = makeConnector(state: .notInstalled)
        await connector.performPrimaryAction()
        let install = Task { await connector.confirmInstall() }
        await eventually("install started") { await runner.installsStarted == 1 }
        await runner.emitInstall(.failed("curl: (6) Could not resolve host: claude.ai"))
        await install.value

        let step = await connector.currentStep()
        XCTAssertEqual(step, .failed(.cliInstallFailed("Claude Code couldn't download. Check your internet connection and try again.")))
    }
}

// MARK: - Error copy

final class ConnectorErrorCopyTests: XCTestCase {
    func testRecoveryLabelsSayWhatTheButtonDoes() {
        XCTAssertEqual(ConnectorError.appNotFound(bundleId: "x").recoveryActionLabel, "Try again")
        XCTAssertEqual(ConnectorError.detectionTimeout.recoveryActionLabel, "Check again")
        XCTAssertEqual(ConnectorError.prerequisiteNotFound("Node.js").recoveryActionLabel, "Install Node.js")
    }

    func testTimeoutCopyDoesNotAssumeASignIn() {
        XCTAssertFalse(ConnectorError.detectionTimeout.userFacingMessage.contains("sign-in"))
    }
}

// MARK: - Login shell

final class LoginShellTests: XCTestCase {
    /// `ls` is often aliased (`alias ls='ls -G'`) in the profile the login shell
    /// reads; the lookup must still report the program.
    func testFindsAToolThroughTheLoginShell() async {
        let found = await LoginShell.find("ls")
        XCTAssertEqual(found?.path, "/bin/ls")
    }

    /// Runs the lookup in a shell where the name is both an alias and a function,
    /// independent of this Mac's own profile files.
    func testLookupSeesThroughAliasesAndFunctions() throws {
        let lookup = try XCTUnwrap(LoginShell.lookupCommand(for: "ls"))
        for shell in ["/bin/zsh", "/bin/bash"] {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: shell)
            process.arguments = ["-c", "alias ls='ls -G'; function ls { :; }; \(lookup)"]
            let output = Pipe()
            process.standardOutput = output
            process.standardError = FileHandle.nullDevice
            try process.run()
            let data = output.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            let path = LoginShell.executablePath(inLookupOutput: String(data: data, encoding: .utf8))
            XCTAssertEqual(path?.path, "/bin/ls", "in \(shell)")
        }
    }

    func testLookupOutputThatIsNotAProgramIsIgnored() {
        XCTAssertNil(LoginShell.executablePath(inLookupOutput: "alias claude='/opt/claude --fast'"))
        XCTAssertNil(LoginShell.executablePath(inLookupOutput: "claude"))
        XCTAssertNil(LoginShell.executablePath(inLookupOutput: "/bin"), "a folder isn't a program")
        XCTAssertEqual(LoginShell.executablePath(inLookupOutput: "Welcome!\n/bin/ls\n")?.path, "/bin/ls")
    }

    func testRejectsNamesThatAreNotPlainToolNames() async {
        let found = await LoginShell.find("ls; echo hi")
        XCTAssertNil(found)
    }

    func testReadsTheFirstLineOfAToolsOutput() async {
        let line = await LoginShell.firstOutputLine(of: URL(fileURLWithPath: "/bin/echo"), args: ["2.1.334 (Claude Code)"])
        XCTAssertEqual(line, "2.1.334 (Claude Code)")
    }
}
