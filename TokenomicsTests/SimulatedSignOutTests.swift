import XCTest
@testable import Tokenomics

// Every test uses its own `SimulatedSignOut` and stub providers: no real keychain,
// files or network, and the app-wide switch is never touched.

final class SimulatedSignOutTests: XCTestCase {

    private func gate(debugTools: Bool = true) -> SimulatedSignOut {
        SimulatedSignOut(debugToolsAvailable: { debugTools })
    }

    /// Turns the switch on the way the view model does: verdict from the real state.
    private func turnOn(_ id: ProviderId, real: ProviderConnectionState, in gate: SimulatedSignOut) -> Bool {
        gate.set(SimulatedSignOut.signedOutState(for: id, real: real), for: id)
    }

    // MARK: Sign-in tools (Codex, Gemini, Cursor, Copilot, Claude)

    func testSignInTool_reportsInstalledNotSignedIn_thenRestores() async throws {
        for id in [ProviderId.codex, .gemini, .cursor, .copilot, .claude] {
            let gate = gate()
            let base = StubUsageProvider(id: id, connection: .connected(plan: "Pro"), result: .success(.stub))
            let provider = SimulatedSignOutProvider(base, id: id, pollInterval: 60, gate: gate)

            let real = await base.checkConnection()
            XCTAssertTrue(turnOn(id, real: real, in: gate))
            let during = await provider.checkConnection()
            XCTAssertEqual(during, .installedNoAuth, "\(id)")
            do {
                _ = try await provider.fetchUsage()
                XCTFail("\(id): usage must not be fetched while simulated")
            } catch let error as AppError {
                guard case .notAuthenticated = error else { return XCTFail("\(id): \(error)") }
            }
            let fetches = await base.fetchCount
            XCTAssertEqual(fetches, 0, "\(id): the real provider is never asked for usage")

            gate.set(nil, for: id)
            let after = await provider.checkConnection()
            XCTAssertEqual(after, .connected(plan: "Pro"), "\(id)")
            _ = try await provider.fetchUsage()
        }
    }

    func testSignInTool_notInstalled_staysNotInstalled() {
        XCTAssertEqual(SimulatedSignOut.signedOutState(for: .codex, real: .notInstalled), .notInstalled)
        XCTAssertEqual(SimulatedSignOut.signedOutState(for: .copilot, real: .authExpired), .installedNoAuth)
    }

    // MARK: Extension-fed web services

    func testWebService_reportsNotConnected_thenRestores() async {
        for id in WebCompanionProvider.webOnlyPools {
            let gate = gate()
            let base = StubUsageProvider(id: id, connection: .connected(plan: "Plus"))
            let provider = SimulatedSignOutProvider(base, id: id, pollInterval: 60, gate: gate)

            XCTAssertTrue(turnOn(id, real: .connected(plan: "Plus"), in: gate))
            let during = await provider.checkConnection()
            XCTAssertEqual(during, .notInstalled, "\(id): incoming extension data is ignored")

            gate.set(nil, for: id)
            let after = await provider.checkConnection()
            XCTAssertEqual(after, .connected(plan: "Plus"), "\(id)")
        }
    }

    // MARK: Guards

    func testCannotTurnOnWithoutDebugTools() async {
        let gate = gate(debugTools: false)
        let base = StubUsageProvider(id: .codex)
        let provider = SimulatedSignOutProvider(base, id: .codex, pollInterval: 60, gate: gate)

        XCTAssertFalse(turnOn(.codex, real: .connected(plan: "Pro"), in: gate))
        XCTAssertNil(gate.signedOutState(for: .codex))
        let state = await provider.checkConnection()
        XCTAssertEqual(state, .connected(plan: "Pro"))
    }

    func testLeftOutServices_cannotBeTurnedOn() {
        let gate = gate()
        for id in [ProviderId.runway, .stableDiffusion, .elevenlabs] {
            XCTAssertFalse(SimulatedSignOut.supported.contains(id))
            XCTAssertFalse(gate.set(.notInstalled, for: id), "\(id)")
            XCTAssertNil(gate.signedOutState(for: id))
        }
    }

    func testNothingPersists() {
        let keysBefore = Set(AppDefaults.store.dictionaryRepresentation().keys)
        let first = gate()
        first.set(.installedNoAuth, for: .codex)

        XCTAssertNil(gate().signedOutState(for: .codex), "a new launch starts with every switch off")
        XCTAssertEqual(Set(AppDefaults.store.dictionaryRepresentation().keys), keysBefore, "nothing written to defaults")
        XCTAssertNil(SimulatedSignOut.shared.signedOutState(for: .codex), "the app-wide switch starts off")
    }
}

private extension ProviderUsageSnapshot {
    static let stub = ProviderUsageSnapshot(
        shortWindow: WindowUsage(label: "5-Hour Window", utilization: 10, resetsAt: .distantFuture, windowDuration: 5 * 3600),
        longWindow: nil,
        planLabel: "Pro",
        extraUsage: nil,
        creditsBalance: nil
    )
}

// MARK: - Production-facing unwrap

final class SimulatedSignOutBridgeSourceTests: XCTestCase {

    /// The wrapper must not hide that a web reading came from the extension; otherwise
    /// it would be exported back to the extension as if the Mac had measured it.
    func testWrappedWebCompanionProvider_isStillBridgeSourced() async {
        let wrapped = SimulatedSignOutProvider.wrapping(WebCompanionProvider(id: .chatgpt, snapshotReader: { nil }))
        let bridgeSourced = await UsageViewModel.isBridgeSourced(wrapped)
        XCTAssertTrue(bridgeSourced)
        let nativeSourced = await UsageViewModel.isBridgeSourced(
            SimulatedSignOutProvider(StubUsageProvider(id: .codex), id: .codex, pollInterval: 60, gate: SimulatedSignOut()))
        XCTAssertFalse(nativeSourced)
    }
}

// MARK: - View model: a fetch already running can't undo the switch

/// Connected, with a fetch that can be held open to mimic a poll in flight.
private actor SlowUsageProvider: UsageProvider {
    let id = ProviderId.codex
    let pollInterval: TimeInterval = 60
    private var delay: Duration = .zero
    private(set) var fetchesStarted = 0

    func setDelay(_ delay: Duration) { self.delay = delay }
    func checkConnection() async -> ProviderConnectionState { .connected(plan: "Pro") }
    func fetchUsage() async throws -> ProviderUsageSnapshot {
        fetchesStarted += 1
        if delay > .zero { try? await Task.sleep(for: delay) }
        return StubUsageProvider.snapshot(30, plan: "Pro")
    }
}

@MainActor
final class SimulatedSignOutViewModelTests: XCTestCase {

    nonisolated(unsafe) private var preserved: PreservedDefaults?

    override func tearDown() {
        // The view model uses the app-wide switch; leave it off for other tests.
        SimulatedSignOut.shared.set(nil, for: .codex)
        preserved?.restore()
        preserved = nil
        super.tearDown()
    }

    private func waitUntil(_ condition: () async -> Bool) async {
        for _ in 0..<300 where !(await condition()) {
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    func testFetchInFlightWhenSwitchTurnsOn_isDropped() async throws {
        try XCTSkipUnless(BuildInfo.showsDebugTools, "the switch only exists in debug/beta builds")
        preserved = PreservedDefaults(keys: ["hiddenProviders", "selectedTab", "hasCompletedOnboarding",
                                             "providerVisibility", "cachedUsage_codex", "cachedUsageTime_codex"])
        let base = SlowUsageProvider()
        let vm = UsageViewModel(providers: [.codex: SimulatedSignOutProvider(base, id: .codex, pollInterval: 60)])
        await vm.fetchProvider(.codex)
        XCTAssertEqual(vm.providerStates[.codex]?.connection.isConnected, true)

        // A poll gets past the wrapper and is still waiting on the real provider...
        await base.setDelay(.milliseconds(400))
        let startedBefore = await base.fetchesStarted
        let inFlight = Task { await vm.fetchProvider(.codex) }
        await waitUntil { await base.fetchesStarted > startedBefore }

        // ...when the switch turns on.
        vm.setSimulatedSignOut(true, for: .codex)
        await waitUntil { vm.providerStates[.codex]?.connection == .installedNoAuth }
        await inFlight.value

        XCTAssertEqual(vm.providerStates[.codex]?.connection, .installedNoAuth,
                       "the older poll must not show the service connected again")
        XCTAssertNil(vm.providerStates[.codex]?.usage)
    }
}
