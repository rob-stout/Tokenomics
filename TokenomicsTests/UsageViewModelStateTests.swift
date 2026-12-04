import XCTest
@testable import Tokenomics

/// The view model's fetch/apply state rules (audit A2-8 asked for these to be tested).
/// Pure static helpers here; tests that need a live view model build it with stub providers.
@MainActor
final class UsageViewModelStateTests: XCTestCase {

    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func snapshot(short: Double, resetsIn: TimeInterval, capturedAt: Date? = nil) -> ProviderUsageSnapshot {
        ProviderUsageSnapshot(
            shortWindow: WindowUsage(label: "5-Hour Window", utilization: short,
                                     resetsAt: now.addingTimeInterval(resetsIn), windowDuration: 5 * 3600),
            longWindow: nil, planLabel: "Pro", extraUsage: nil, creditsBalance: nil, capturedAt: capturedAt
        )
    }

    private func state(usage: ProviderUsageSnapshot?, error: AppError? = nil, synced: Date?) -> ProviderState {
        ProviderState(connection: .connected(plan: "Pro"), usage: usage, error: error,
                      lastSynced: synced, isLoading: false)
    }

    // MARK: - A4: passed resets

    func testPassedReset_isEmptiedForRealResets() {
        let usage = snapshot(short: 100, resetsIn: -60)
        let shown = UsageViewModel.usageClearingPassedResets(
            usage, for: .claude, readAt: now.addingTimeInterval(-3600), now: now)
        XCTAssertEqual(shown?.shortWindow.utilization, 0)
    }

    /// A reading taken after its own reset time is the server's current number
    /// (late rollover, day-granular reset dates): keep it.
    func testReadingTakenAfterItsResetTime_isKept() {
        let usage = snapshot(short: 100, resetsIn: -60)
        let shown = UsageViewModel.usageClearingPassedResets(usage, for: .copilot, readAt: now, now: now)
        XCTAssertEqual(shown?.shortWindow.utilization, 100)
    }

    func testPassedRunOutEstimate_isKeptForPrepaidCredits() {
        let usage = snapshot(short: 80, resetsIn: -60)
        for id in [ProviderId.runway, .stableDiffusion] {
            XCTAssertEqual(UsageViewModel.usageClearingPassedResets(usage, for: id, readAt: nil, now: now)?.shortWindow.utilization, 80)
        }
    }

    // MARK: - A2-3: data age

    func testDataAge_isOldestReadingShown_notNewest() {
        let stale = state(usage: snapshot(short: 10, resetsIn: 3600), synced: now.addingTimeInterval(-2400))
        let fresh = state(usage: snapshot(short: 10, resetsIn: 3600), synced: now)
        let noNumbers = state(usage: nil, synced: now.addingTimeInterval(-9999))
        XCTAssertEqual(UsageViewModel.dataAge(of: [fresh, stale, noNumbers]), now.addingTimeInterval(-2400))
        XCTAssertNil(UsageViewModel.dataAge(of: [noNumbers]))
    }

    func testRefreshProblemNote_errorOverOldNumbers_saysHowOld() {
        let failing = state(usage: snapshot(short: 10, resetsIn: 3600), error: .httpError(statusCode: 500),
                            synced: now.addingTimeInterval(-40 * 60))
        XCTAssertEqual(UsageViewModel.refreshProblemNote(for: failing, now: now),
                       "Couldn't refresh · last read 40m ago")
    }

    func testRefreshProblemNote_noErrorOrNoNumbers_isNil() {
        XCTAssertNil(UsageViewModel.refreshProblemNote(
            for: state(usage: snapshot(short: 1, resetsIn: 60), synced: now), now: now))
        XCTAssertNil(UsageViewModel.refreshProblemNote(
            for: state(usage: nil, error: .networkUnavailable, synced: now), now: now))
    }

    // MARK: - Live view model with stub providers

    // Set and restored on the test's own thread; tearDown is nonisolated.
    nonisolated(unsafe) private var preserved: PreservedDefaults?

    override func tearDown() {
        preserved?.restore()
        preserved = nil
        super.tearDown()
    }

    /// Keys a stub-driven view model writes: the usage cache for the ids under test.
    private func preserveCache(for ids: [ProviderId]) {
        preserved = PreservedDefaults(keys: ["hiddenProviders", "selectedTab", "hasCompletedOnboarding", "providerVisibility",
                                             DemoModeService.userDefaultsKey]
            + ids.flatMap { ["cachedUsage_\($0.rawValue)", "cachedUsageTime_\($0.rawValue)"] })
    }

    /// A connected Runway stub with numbers, fetched once through the real path.
    private func connectedRunway() async -> (UsageViewModel, StubUsageProvider) {
        let stub = StubUsageProvider(id: .runway, connection: .connected(plan: "API"),
                                     result: .success(StubUsageProvider.snapshot()))
        let vm = UsageViewModel(providers: [.runway: stub])
        await vm.rederiveAfterCredentialRemoved(.runway) // connected → re-fetched
        return (vm, stub)
    }

    // MARK: M3-2: Disconnect takes effect at once

    func testDisconnect_runway_isNotConnectedAndDropsNumbers() async {
        preserveCache(for: [.runway])
        let (vm, stub) = await connectedRunway()
        XCTAssertNotNil(vm.providerStates[.runway]?.usage)

        await stub.set(connection: .notInstalled) // key deleted
        await stub.set(result: .failure(.notAuthenticated))
        await vm.rederiveAfterCredentialRemoved(.runway)

        XCTAssertEqual(vm.providerStates[.runway]?.connection, .notInstalled)
        XCTAssertNil(vm.providerStates[.runway]?.usage)
        XCTAssertFalse(vm.visibleProviders.contains(.runway))
    }

    func testPoll_notAuthenticated_rederivesInsteadOfStayingConnected() async {
        preserveCache(for: [.runway])
        let (vm, stub) = await connectedRunway()

        await stub.set(connection: .notInstalled)
        await stub.set(result: .failure(.notAuthenticated))
        await vm.fetchProvider(.runway)

        XCTAssertEqual(vm.providerStates[.runway]?.connection, .notInstalled)
        XCTAssertNil(vm.providerStates[.runway]?.usage)
    }

    // MARK: A8: a provider that just connected gets its numbers in the same poll

    func testPoll_notConnectedToConnected_fetchesNumbersAtOnce() async {
        preserveCache(for: [.runway])
        let stub = StubUsageProvider(id: .runway, connection: .notInstalled,
                                     result: .success(StubUsageProvider.snapshot(33)))
        let vm = UsageViewModel(providers: [.runway: stub])
        await vm.fetchProvider(.runway) // still not installed
        XCTAssertNil(vm.providerStates[.runway]?.usage)

        await stub.set(connection: .connected(plan: "API"))
        await vm.fetchProvider(.runway)
        XCTAssertEqual(vm.providerStates[.runway]?.connection, .connected(plan: "API"))
        XCTAssertEqual(vm.providerStates[.runway]?.usage?.shortWindow.utilization, 33)
    }

    // MARK: A2-2: an unavailable provider shows no frozen numbers

    func testUsageToKeep_unavailable_dropsFrozenNumbers() {
        let usage = snapshot(short: 30, resetsIn: 3600)
        XCTAssertNil(UsageViewModel.usageToKeep(usage, for: .unavailable(reason: "Personal Google accounts no longer work")))
        XCTAssertNil(UsageViewModel.usageToKeep(usage, for: .authExpired))
        XCTAssertNotNil(UsageViewModel.usageToKeep(usage, for: .connected(plan: "Pro")))
    }

    func testMenuBar_onlyProviderUnavailable_isError_notLoading() async {
        preserveCache(for: [.gemini])
        let reason = "Personal Google accounts no longer work with Gemini CLI"
        let stub = StubUsageProvider(id: .gemini, connection: .unavailable(reason: reason))
        let vm = UsageViewModel(providers: [.gemini: stub])
        await vm.fetchProvider(.gemini) // not connected → re-check → .unavailable
        XCTAssertEqual(vm.unavailableReason(for: .gemini), reason)
        XCTAssertNil(vm.providerStates[.gemini]?.usage)
        XCTAssertEqual(vm.menuBarState, .error)
    }

    // MARK: M3-5: cached numbers show at once, before detection returns

    func testLaunch_cachedProvider_isVisibleBeforeDetection() {
        preserveCache(for: [.copilot])
        SettingsService.cacheUsage(StubUsageProvider.snapshot(44, plan: "Pro"), for: .copilot)
        let stub = StubUsageProvider(id: .copilot, checkDelay: .seconds(60)) // a check that hangs
        let vm = UsageViewModel(providers: [.copilot: stub])

        XCTAssertTrue(vm.visibleProviders.contains(.copilot))
        XCTAssertEqual(vm.providerStates[.copilot]?.usage?.shortWindow.utilization, 44)
        XCTAssertNotEqual(vm.menuBarState, .unauthenticated)
    }

    func testDetection_correctsASeededProviderThatIsGone() async {
        preserveCache(for: [.copilot])
        SettingsService.cacheUsage(StubUsageProvider.snapshot(44, plan: "Pro"), for: .copilot)
        let stub = StubUsageProvider(id: .copilot, connection: .notInstalled)
        let vm = UsageViewModel(providers: [.copilot: stub])
        await vm.detectProviders()
        XCTAssertEqual(vm.providerStates[.copilot]?.connection, .notInstalled)
        XCTAssertFalse(vm.visibleProviders.contains(.copilot))
    }

    // MARK: A13: leaving demo mode drops fake connections

    func testDemoOff_providerUserDoesNotHave_isNotLeftConnected() throws {
        try XCTSkipUnless(BuildInfo.showsDebugTools, "demo mode only exists in debug/beta builds")
        preserveCache(for: [.runway])
        let stub = StubUsageProvider(id: .runway, connection: .notInstalled, result: .failure(.notAuthenticated))
        let vm = UsageViewModel(providers: [.runway: stub])

        vm.demoModeEnabled = true
        XCTAssertEqual(vm.providerStates[.runway]?.connection.isConnected, true, "demo marks everything connected")

        vm.demoModeEnabled = false
        XCTAssertNil(vm.providerStates[.runway], "no cache, no real connection: nothing left from the demo")
        XCTAssertFalse(vm.visibleProviders.contains(.runway))
    }

    // MARK: C4: the extension stops showing a hidden or signed-out provider's Mac numbers

    private func exportedNativeIds(in container: URL) throws -> Set<String> {
        let data = try Data(contentsOf: container.appendingPathComponent("mac-side.json"))
        return Set(try JSONDecoder.bridge.decode(MacSideState.self, from: data).nativeSnapshots.keys)
    }

    func testHidingOrSigningOut_clearsExportedNativeSnapshot() async throws {
        preserveCache(for: [.runway, .copilot])
        let container = FileManager.default.temporaryDirectory.appendingPathComponent("c4-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: container) }

        let runway = StubUsageProvider(id: .runway, connection: .connected(plan: "API"),
                                       result: .success(StubUsageProvider.snapshot()))
        let copilot = StubUsageProvider(id: .copilot, connection: .connected(plan: "Pro"),
                                        result: .success(StubUsageProvider.snapshot(plan: "Pro")))
        let vm = UsageViewModel(providers: [.runway: runway, .copilot: copilot])
        vm.macSideStateExporter = MacSideStateExporter(containerURL: container)
        await vm.fetchProvider(.runway)
        await vm.fetchProvider(.copilot)
        try await Task.sleep(for: .milliseconds(400)) // exporter debounce
        XCTAssertEqual(try exportedNativeIds(in: container), ["runway", "copilot"])

        vm.toggleVisibility(for: .runway) // hide
        await copilot.set(result: .failure(.tokenExpired)) // signed out → auth expired
        await vm.fetchProvider(.copilot)
        await vm.fetchProvider(.runway) // a hidden provider's poll must not re-export it
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(try exportedNativeIds(in: container), [])
    }

    // MARK: B2-3: an empty widget state is written once detection is done

    func testWidgets_emptyListWrittenOnlyAfterDetection() {
        XCTAssertFalse(UsageViewModel.shouldWriteWidgets(entryCount: 0, needsReauth: false, detectionDone: false))
        XCTAssertTrue(UsageViewModel.shouldWriteWidgets(entryCount: 0, needsReauth: false, detectionDone: true))
        XCTAssertTrue(UsageViewModel.shouldWriteWidgets(entryCount: 0, needsReauth: true, detectionDone: false))
        XCTAssertTrue(UsageViewModel.shouldWriteWidgets(entryCount: 2, needsReauth: false, detectionDone: false))
    }

    // MARK: A2-5: wake and network return

    func testNetworkRestored_onlyOfflineToOnlineCounts() {
        XCTAssertTrue(SystemEventMonitor.isRestored(previous: false, current: true))
        XCTAssertFalse(SystemEventMonitor.isRestored(previous: nil, current: true), "first report at start")
        XCTAssertFalse(SystemEventMonitor.isRestored(previous: true, current: true))
        XCTAssertFalse(SystemEventMonitor.isRestored(previous: true, current: false))
    }

    func testProvidersToRetry_areConnectedOnesWhoseFetchFailed() {
        let failing = state(usage: nil, error: .networkUnavailable, synced: nil)
        let fine = state(usage: snapshot(short: 1, resetsIn: 60), synced: now)
        let signedOut = ProviderState(connection: .authExpired, usage: nil, error: .tokenExpired,
                                      lastSynced: nil, isLoading: false)
        XCTAssertEqual(UsageViewModel.providersToRetry([.claude: failing, .codex: fine, .runway: signedOut]),
                       [.claude])
    }
}
