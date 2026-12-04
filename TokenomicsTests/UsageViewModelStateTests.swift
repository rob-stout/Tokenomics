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
        let shown = UsageViewModel.usageClearingPassedResets(usage, for: .claude, now: now)
        XCTAssertEqual(shown?.shortWindow.utilization, 0)
    }

    func testPassedRunOutEstimate_isKeptForPrepaidCredits() {
        let usage = snapshot(short: 80, resetsIn: -60)
        for id in [ProviderId.runway, .stableDiffusion] {
            XCTAssertEqual(UsageViewModel.usageClearingPassedResets(usage, for: id, now: now)?.shortWindow.utilization, 80)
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

    private var preserved: PreservedDefaults?

    override func tearDown() {
        preserved?.restore()
        preserved = nil
        super.tearDown()
    }

    /// Keys a stub-driven view model writes: the usage cache for the ids under test.
    private func preserveCache(for ids: [ProviderId]) {
        preserved = PreservedDefaults(keys: ["hiddenProviders", "selectedTab"]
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
}
