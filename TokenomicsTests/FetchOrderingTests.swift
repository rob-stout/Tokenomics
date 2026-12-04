import XCTest
@testable import Tokenomics

/// R7: a fetch that started earlier must never overwrite a newer reading. Two
/// fetches of one provider can overlap (poll loop, network-restored retry, the
/// popover's stale refresh and Refresh all fetch directly); the later one wins.
@MainActor
final class FetchOrderingTests: XCTestCase {

    /// Each `fetchUsage` call waits until the test answers it, so the test decides
    /// the order in which overlapping fetches finish.
    actor GatedProvider: UsageProvider {
        let id: ProviderId
        let pollInterval: TimeInterval = 60
        private var waiting: [Int: CheckedContinuation<Result<ProviderUsageSnapshot, AppError>, Never>] = [:]
        private(set) var calls = 0

        init(id: ProviderId) { self.id = id }

        func checkConnection() async -> ProviderConnectionState { .connected(plan: "API") }

        func fetchUsage() async throws -> ProviderUsageSnapshot {
            calls += 1
            let call = calls
            return try await withCheckedContinuation { waiting[call] = $0 }.get()
        }

        func isWaiting(_ call: Int) -> Bool { waiting[call] != nil }

        func answer(_ call: Int, with result: Result<ProviderUsageSnapshot, AppError>) {
            waiting.removeValue(forKey: call)?.resume(returning: result)
        }
    }

    nonisolated(unsafe) private var preserved: PreservedDefaults?

    override func tearDown() {
        preserved?.restore()
        preserved = nil
        super.tearDown()
    }

    private func makeModel() -> (UsageViewModel, GatedProvider) {
        preserved = PreservedDefaults(keys: ["hiddenProviders", "selectedTab", "hasCompletedOnboarding", "providerVisibility",
                                             DemoModeService.userDefaultsKey,
                                             "cachedUsage_runway", "cachedUsageTime_runway"])
        let provider = GatedProvider(id: .runway)
        return (UsageViewModel(providers: [.runway: provider]), provider)
    }

    private func waitUntilWaiting(_ provider: GatedProvider, call: Int) async {
        for _ in 0..<1000 {
            if await provider.isWaiting(call) { return }
            await Task.yield()
        }
        XCTFail("fetch \(call) never started")
    }

    /// Connects the provider and gives it a first reading R0.
    private func connect(_ model: UsageViewModel, _ provider: GatedProvider) async {
        let first = Task { await model.fetchProvider(.runway) } // not connected → connects, then fetches
        await waitUntilWaiting(provider, call: 1)
        await provider.answer(1, with: .success(StubUsageProvider.snapshot(10)))
        await first.value
        XCTAssertEqual(model.providerStates[.runway]?.usage?.shortWindow.utilization, 10)
    }

    /// The review's case: a poll hangs until it times out, a retry gets a fresh
    /// reading, then the hung poll fails and must not put back the old numbers.
    func testSlowFailingFetch_finishingLate_keepsTheNewerReading() async {
        let (model, provider) = makeModel()
        await connect(model, provider)

        let slow = Task { await model.fetchProvider(.runway) }
        await waitUntilWaiting(provider, call: 2)
        let fast = Task { await model.fetchProvider(.runway) }
        await waitUntilWaiting(provider, call: 3)

        await provider.answer(3, with: .success(StubUsageProvider.snapshot(50)))
        await fast.value
        await provider.answer(2, with: .failure(.networkUnavailable))
        await slow.value

        let state = model.providerStates[.runway]
        XCTAssertEqual(state?.usage?.shortWindow.utilization, 50, "the newer reading stays")
        XCTAssertNil(state?.error, "the older fetch's failure isn't shown over a newer success")
    }

    func testSlowSuccessfulFetch_finishingLate_keepsTheNewerReading() async {
        let (model, provider) = makeModel()
        await connect(model, provider)

        let slow = Task { await model.fetchProvider(.runway) }
        await waitUntilWaiting(provider, call: 2)
        let fast = Task { await model.fetchProvider(.runway) }
        await waitUntilWaiting(provider, call: 3)

        await provider.answer(3, with: .success(StubUsageProvider.snapshot(50)))
        await fast.value
        await provider.answer(2, with: .success(StubUsageProvider.snapshot(20)))
        await slow.value

        XCTAssertEqual(model.providerStates[.runway]?.usage?.shortWindow.utilization, 50)
    }

    /// In order, each result applies as usual.
    func testFetchesFinishingInOrder_eachApplies() async {
        let (model, provider) = makeModel()
        await connect(model, provider)

        let older = Task { await model.fetchProvider(.runway) }
        await waitUntilWaiting(provider, call: 2)
        let newer = Task { await model.fetchProvider(.runway) }
        await waitUntilWaiting(provider, call: 3)

        await provider.answer(2, with: .success(StubUsageProvider.snapshot(20)))
        await older.value
        XCTAssertEqual(model.providerStates[.runway]?.usage?.shortWindow.utilization, 20)
        await provider.answer(3, with: .success(StubUsageProvider.snapshot(50)))
        await newer.value
        XCTAssertEqual(model.providerStates[.runway]?.usage?.shortWindow.utilization, 50)
    }
}
