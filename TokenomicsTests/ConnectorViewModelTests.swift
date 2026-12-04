import XCTest
@testable import Tokenomics

// MARK: - Test double

/// Connector whose step the test sets, and whose actions change it the way the
/// real connectors do: some change the step at once and keep running, some await
/// something first.
private actor ScriptedConnector: ProviderConnector {
    nonisolated let id: ProviderId
    nonisolated let pipelineKind: ConnectorPipelineKind = .multiStep

    private var step: ConnectorStep
    private(set) var cancelCount = 0
    private(set) var clearFailureCount = 0

    /// What `performPrimaryAction()` / `confirmInstall()` move to, after waiting
    /// `actionDelay`. Afterwards the action keeps "running" for `runsFor`.
    private var actionResult: ConnectorStep?
    private var actionDelay: Duration = .zero
    private var runsFor: Duration = .zero
    private var cancelResult: ConnectorStep?

    init(id: ProviderId = .gemini, step: ConnectorStep) {
        self.id = id
        self.step = step
    }

    func set(_ step: ConnectorStep) { self.step = step }

    func script(result: ConnectorStep, delay: Duration = .zero, runsFor: Duration = .zero) {
        actionResult = result
        actionDelay = delay
        self.runsFor = runsFor
    }

    func scriptCancel(result: ConnectorStep) { cancelResult = result }

    func currentStep() async -> ConnectorStep { step }

    func performPrimaryAction() async { await runAction() }

    func confirmInstall() async { await runAction() }

    func cancel() async {
        cancelCount += 1
        if let cancelResult { step = cancelResult }
    }

    /// The real connectors reset here, which stops whatever they were running.
    func clearFailure() async { clearFailureCount += 1 }

    private func runAction() async {
        if actionDelay > .zero { try? await Task.sleep(for: actionDelay) }
        if let actionResult { step = actionResult }
        if runsFor > .zero { try? await Task.sleep(for: runsFor) }
    }
}

// MARK: - Tests

@MainActor
final class ConnectorViewModelTests: XCTestCase {

    private func makeViewModel(
        _ connector: ScriptedConnector,
        pollInterval: TimeInterval = 0.01,
        timeoutLimit: @escaping @Sendable (ConnectorStep) -> TimeInterval? = ConnectorViewModel.timeoutLimit(for:),
        onOutcome: @escaping (ConnectorViewModel.Outcome) -> Void = { _ in }
    ) -> ConnectorViewModel {
        ConnectorViewModel(
            connector: connector,
            pollInterval: pollInterval,
            timeoutLimit: timeoutLimit,
            onOutcome: onOutcome
        )
    }

    /// Polls `condition` on the main actor until it holds or `timeout` passes.
    private func waitUntil(_ timeout: TimeInterval = 1, _ condition: () -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return condition()
    }

    private func waitForCancelCount(_ connector: ScriptedConnector, _ expected: Int) async -> Bool {
        let deadline = Date().addingTimeInterval(1)
        while Date() < deadline {
            if await connector.cancelCount == expected { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return await connector.cancelCount == expected
    }

    // MARK: Timeouts

    func testUserDecisionScreensNeverTimeOut() {
        let decisionSteps: [ConnectorStep] = [
            .needsAction,
            .confirmingInstall(title: "Install Node.js", body: ""),
            .confirmingInstall(title: "Sign in to Cursor", body: "", signInFramed: true),
            .previewExternalSteps(headline: "", body: "", items: [], primaryLabel: "Open Terminal"),
            .awaitingUserConfirm(message: "Continue?"),
            .openProviderSite(headline: "", body: "", ctaLabel: "Open Runway"),
            .pasteAPIKey(providerName: "Runway", helpURL: nil),
        ]
        for step in decisionSteps {
            XCTAssertNil(ConnectorViewModel.timeoutLimit(for: step), "\(step) must wait on the user")
        }
    }

    func testStuckDetectingHasALimitAndInstallsGetLongOnes() throws {
        let detecting = try XCTUnwrap(ConnectorViewModel.timeoutLimit(for: .detecting))
        XCTAssertLessThanOrEqual(detecting, 120)
        let install = try XCTUnwrap(ConnectorViewModel.timeoutLimit(for: .installing(progress: nil)))
        XCTAssertGreaterThanOrEqual(install, 15 * 60)
        let dependency = try XCTUnwrap(ConnectorViewModel.timeoutLimit(for: .installingDependency(name: "Node.js", progress: nil)))
        XCTAssertGreaterThanOrEqual(dependency, 15 * 60)
    }

    func testPollingTimesOutAStuckDetectingStep() async {
        let connector = ScriptedConnector(step: .detecting)
        let viewModel = makeViewModel(connector, timeoutLimit: { $0 == .detecting ? 0.05 : nil })
        viewModel.start()
        defer { viewModel.stop() }

        let timedOut = await waitUntil { viewModel.step == .failed(.detectionTimeout) }
        XCTAssertTrue(timedOut)
        // The red segment is the step that stalled (checking), not sign-in.
        XCTAssertEqual(viewModel.stepperItems.map(\.state), [.error, .upcoming, .upcoming, .upcoming])
    }

    func testPollingNeverTimesOutAnInstallConfirmScreen() async {
        let confirm = ConnectorStep.confirmingInstall(title: "Install Node.js", body: "")
        let connector = ScriptedConnector(step: confirm)
        // Any step with a limit gets a tiny one, so only "no limit" survives.
        let viewModel = makeViewModel(connector, timeoutLimit: { ConnectorViewModel.timeoutLimit(for: $0).map { _ in 0.01 } })
        viewModel.start()
        defer { viewModel.stop() }

        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(viewModel.step, confirm)
    }

    func testTimeoutDuringInstallMarksTheInstallSegment() async {
        let connector = ScriptedConnector(step: .installing(progress: nil))
        let viewModel = makeViewModel(connector, timeoutLimit: { _ in 0.05 })
        viewModel.start()
        defer { viewModel.stop() }

        _ = await waitUntil { viewModel.step == .failed(.detectionTimeout) }
        XCTAssertEqual(viewModel.stepperItems.map(\.state), [.completed, .error, .upcoming, .upcoming])
    }

    /// A sign-in that finishes after "taking longer than expected" must still
    /// show as connected, without the user tapping anything.
    func testALateSuccessAfterATimeoutStillConnects() async {
        let connector = ScriptedConnector(step: .awaitingOAuth(code: nil))
        let viewModel = makeViewModel(connector, timeoutLimit: { $0 == .awaitingOAuth(code: nil) ? 0.05 : nil })
        viewModel.start()
        defer { viewModel.stop() }
        _ = await waitUntil { viewModel.step == .failed(.detectionTimeout) }

        // Still waiting: the timeout message stays up.
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(viewModel.step, .failed(.detectionTimeout))

        await connector.set(.connected(plan: "Pro"))
        let connected = await waitUntil { viewModel.step == .connected(plan: "Pro") }
        XCTAssertTrue(connected)
    }

    /// "Check again" after a timeout used to reset the connector, which killed the
    /// install or sign-in it was waiting on. It must only look again.
    func testCheckAgainAfterATimeoutLooksWithoutResettingTheConnector() async {
        let connector = ScriptedConnector(step: .startingSignIn)
        let viewModel = makeViewModel(connector, timeoutLimit: { $0 == .startingSignIn ? 0.05 : nil })
        viewModel.start()
        defer { viewModel.stop() }
        _ = await waitUntil { viewModel.step == .failed(.detectionTimeout) }

        await connector.set(.awaitingOAuth(code: nil))
        viewModel.tappedRecovery()

        let rechecked = await waitUntil { viewModel.step == .awaitingOAuth(code: nil) }
        XCTAssertTrue(rechecked)
        let clears = await connector.clearFailureCount
        let cancels = await connector.cancelCount
        XCTAssertEqual(clears, 0)
        XCTAssertEqual(cancels, 0)
    }

    /// A real failure from the connector still resets it on retry.
    func testRetryAfterAConnectorFailureStillClearsIt() async {
        let connector = ScriptedConnector(step: .failed(.cliInstallFailed("")))
        let viewModel = makeViewModel(connector)
        viewModel.start()
        defer { viewModel.stop() }
        _ = await waitUntil { viewModel.step == .failed(.cliInstallFailed("")) }

        viewModel.tappedRecovery()
        let cleared = await waitUntilAsync { await connector.clearFailureCount == 1 }
        XCTAssertTrue(cleared)
    }

    private func waitUntilAsync(_ timeout: TimeInterval = 1, _ condition: () async -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if await condition() { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return await condition()
    }

    // MARK: Skip

    /// "Skip for now" used to wait for the next poll to tell the container, and
    /// the skipped step showed a blank screen meanwhile.
    func testSkipIsReportedRightAwayAndOnce() async {
        var outcomes: [ConnectorViewModel.Outcome] = []
        let connector = ScriptedConnector(step: .needsAction)
        await connector.script(result: .skipped)
        // Fast polls, so the poll and the tap's refresh both see `.skipped`.
        let viewModel = makeViewModel(connector, pollInterval: 0.01, onOutcome: { outcomes.append($0) })
        viewModel.start()
        defer { viewModel.stop() }
        _ = await waitUntil { viewModel.step == .needsAction }

        viewModel.tappedPrimary()
        let reported = await waitUntil(0.5) { !outcomes.isEmpty }
        XCTAssertTrue(reported)
        try? await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(outcomes.count, 1)
    }

    func testSkipFromATapIsReportedWithoutWaitingForAPoll() async {
        var outcomes: [ConnectorViewModel.Outcome] = []
        let connector = ScriptedConnector(step: .needsAction)
        await connector.script(result: .skipped)
        let viewModel = makeViewModel(connector, pollInterval: 60, onOutcome: { outcomes.append($0) })
        viewModel.start()
        defer { viewModel.stop() }
        _ = await waitUntil { viewModel.step == .needsAction }

        viewModel.tappedPrimary()
        let reported = await waitUntil(0.5) { outcomes.count == 1 }
        XCTAssertTrue(reported, "the tap's own refresh must report the skip")
    }

    // MARK: Taps refresh right away

    /// A view model showing the connector's current step whose next poll is far
    /// off, so only a tap's own refresh can change the screen.
    private func showing(_ connector: ScriptedConnector) async -> ConnectorViewModel {
        let viewModel = makeViewModel(connector, pollInterval: 60)
        viewModel.start()
        let shown = await connector.currentStep()
        _ = await waitUntil { viewModel.step == shown }
        return viewModel
    }

    func testConfirmInstallShowsTheInstallWithoutWaitingForAPoll() async {
        let connector = ScriptedConnector(step: .confirmingInstall(title: "Install Node.js", body: ""))
        // Like the real install: the step changes, then the install runs for a long time.
        await connector.script(result: .installingDependency(name: "Node.js", progress: nil), runsFor: .seconds(30))
        let viewModel = await showing(connector)
        defer { viewModel.stop() }
        viewModel.tappedConfirmInstall()

        let updated = await waitUntil(0.5) { viewModel.step == .installingDependency(name: "Node.js", progress: nil) }
        XCTAssertTrue(updated)
    }

    func testPrimaryTapCatchesAStepThatChangesAfterAnAwait() async {
        let connector = ScriptedConnector(step: .needsAction)
        // Codex/Gemini/Copilot check the provider before their step changes.
        await connector.script(result: .startingSignIn, delay: .milliseconds(150), runsFor: .seconds(30))
        let viewModel = await showing(connector)
        defer { viewModel.stop() }
        viewModel.tappedPrimary()

        let updated = await waitUntil(1) { viewModel.step == .startingSignIn }
        XCTAssertTrue(updated, "tap should show the new step well before the next 1.5s poll")
    }

    func testCancelTapRefreshes() async {
        let connector = ScriptedConnector(step: .installing(progress: nil))
        await connector.scriptCancel(result: .needsAction)
        let viewModel = await showing(connector)
        defer { viewModel.stop() }
        viewModel.tappedCancel()

        let updated = await waitUntil(0.5) { viewModel.step == .needsAction }
        XCTAssertTrue(updated)
    }

    // MARK: Leaving cancels

    func testLeavingMidInstallCancelsTheConnectorOnce() async {
        let connector = ScriptedConnector(step: .installing(progress: nil))
        let viewModel = makeViewModel(connector)
        viewModel.start()
        _ = await waitUntil { viewModel.step == .installing(progress: nil) }

        viewModel.leave()
        // Back + the screen disappearing both call leave(); that's one exit.
        viewModel.leave()

        let cancelledOnce = await waitForCancelCount(connector, 1)
        XCTAssertTrue(cancelledOnce)
        try? await Task.sleep(for: .milliseconds(100))
        let cancelCount = await connector.cancelCount
        XCTAssertEqual(cancelCount, 1)
    }

    func testLeavingAfterConnectingDoesNotCancel() async {
        let connector = ScriptedConnector(step: .connected(plan: "Pro"))
        let viewModel = makeViewModel(connector)
        viewModel.start()
        _ = await waitUntil { viewModel.step == .connected(plan: "Pro") }

        viewModel.leave()
        try? await Task.sleep(for: .milliseconds(100))
        let cancelCount = await connector.cancelCount
        XCTAssertEqual(cancelCount, 0)
    }

    func testReturningToTheScreenArmsLeaveAgain() async {
        let connector = ScriptedConnector(step: .startingSignIn)
        let viewModel = makeViewModel(connector)
        viewModel.start()
        _ = await waitUntil { viewModel.step == .startingSignIn }
        viewModel.leave()
        _ = await waitForCancelCount(connector, 1)

        viewModel.start()
        viewModel.leave()
        let cancelledAgain = await waitForCancelCount(connector, 2)
        XCTAssertTrue(cancelledAgain)
    }

    // MARK: Stepper

    func testStartingSignInHighlightsSignIn() async {
        let connector = ScriptedConnector(step: .startingSignIn)
        let viewModel = makeViewModel(connector)
        viewModel.start()
        defer { viewModel.stop() }
        _ = await waitUntil { viewModel.step == .startingSignIn }
        XCTAssertEqual(viewModel.stepperItems.map(\.state), [.completed, .completed, .active, .upcoming])
    }

    func testToolNotFoundAfterSkipBelongsToInstalling() async {
        let connector = ScriptedConnector(step: .failed(.prerequisiteNotFound("Node.js")))
        let viewModel = makeViewModel(connector)
        viewModel.start()
        _ = await waitUntil { viewModel.step == .failed(.prerequisiteNotFound("Node.js")) }
        XCTAssertEqual(viewModel.stepperItems.map(\.state), [.completed, .error, .upcoming, .upcoming])
    }

    func testUnknownErrorMarksTheStepItHappenedIn() async {
        // Gemini reports a personal Google account as `.unknown` during sign-in.
        let connector = ScriptedConnector(step: .awaitingOAuth(code: nil))
        let viewModel = makeViewModel(connector)
        viewModel.start()
        _ = await waitUntil { viewModel.step == .awaitingOAuth(code: nil) }
        await connector.set(.failed(.unknown("Personal Google accounts no longer work with Gemini CLI")))
        _ = await waitUntil { if case .failed = viewModel.step { return true } else { return false } }
        XCTAssertEqual(viewModel.stepperItems.map(\.state), [.completed, .completed, .error, .upcoming])
    }

    func testNeedsActionThatLeadsToAnInstallDoesNotClaimInstallingIsDone() {
        XCTAssertEqual(ConnectorViewModel.needsActionSegment(for: .cursor, ghInstalled: { true }), 1)
        XCTAssertEqual(ConnectorViewModel.needsActionSegment(for: .runway, ghInstalled: { true }), 1)
        XCTAssertEqual(ConnectorViewModel.needsActionSegment(for: .copilot, ghInstalled: { false }), 1)
        XCTAssertEqual(ConnectorViewModel.needsActionSegment(for: .copilot, ghInstalled: { true }), 2)
        XCTAssertEqual(ConnectorViewModel.needsActionSegment(for: .claude, ghInstalled: { false }), 2)
    }
}
