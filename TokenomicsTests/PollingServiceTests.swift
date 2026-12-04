import XCTest
@testable import Tokenomics

// MARK: - PollingService Tests

final class PollingServiceTests: XCTestCase {

    // MARK: - Initial Tick

    /// start() must fire the action for all registered providers immediately,
    /// not after waiting for the first tickInterval (60s).
    func testStart_firesInitialTickImmediately() async {
        let service = PollingService(idleTimeout: 600)
        await service.registerProvider(.claude, interval: 600)
        await service.registerProvider(.codex, interval: 60)

        // Providers now fetch side by side, so the expectations record who ticked.
        let claudeTicked = expectation(description: "Claude receives the initial tick")
        let codexTicked = expectation(description: "Codex receives the initial tick")

        await service.start { id in
            if id == .claude { claudeTicked.fulfill() }
            if id == .codex { codexTicked.fulfill() }
        }

        await fulfillment(of: [claudeTicked, codexTicked], timeout: 2.0)

        await service.stop()
    }

    // MARK: - Start idempotency

    /// Calling start() a second time while already running must not create a second loop.
    func testStart_idempotent_doesNotDoubleTickProviders() async {
        let service = PollingService(idleTimeout: 600)
        await service.registerProvider(.claude, interval: 600)

        var tickCount = 0
        let action: @Sendable (ProviderId) async -> Void = { _ in
            tickCount += 1
        }

        await service.start(action: action)
        // Give the initial tick a moment
        try? await Task.sleep(for: .milliseconds(100))
        let countAfterFirstStart = tickCount

        await service.start(action: action) // should be no-op
        try? await Task.sleep(for: .milliseconds(100))

        await service.stop()
        // Second start must not have added more ticks
        XCTAssertEqual(tickCount, countAfterFirstStart,
            "Second start() call must be a no-op when polling is already active")
    }

    // MARK: - isRunning

    func testIsRunning_beforeStart_isFalse() async {
        let service = PollingService()
        let running = await service.isRunning
        XCTAssertFalse(running)
    }

    func testIsRunning_afterStart_isTrue() async {
        let service = PollingService(idleTimeout: 600)
        await service.registerProvider(.claude, interval: 600)
        await service.start { _ in }
        let running = await service.isRunning
        XCTAssertTrue(running)
        await service.stop()
    }

    func testIsRunning_afterStop_isFalse() async {
        let service = PollingService(idleTimeout: 600)
        await service.registerProvider(.claude, interval: 600)
        await service.start { _ in }
        await service.stop()
        let running = await service.isRunning
        XCTAssertFalse(running)
    }

    // MARK: - Provider Schedule

    /// A provider with no lastFetched must report isDue
    func testProviderSchedule_neverFetched_isDue() {
        let schedule = PollingService.ProviderSchedule(interval: 600, lastFetched: nil)
        XCTAssertTrue(schedule.isDue(now: Date()))
    }

    /// A provider fetched just now is NOT due
    func testProviderSchedule_justFetched_isNotDue() {
        let schedule = PollingService.ProviderSchedule(interval: 600, lastFetched: Date())
        XCTAssertFalse(schedule.isDue(now: Date()))
    }

    /// A provider fetched more than interval ago IS due
    func testProviderSchedule_pastInterval_isDue() {
        let lastFetch = Date().addingTimeInterval(-601)
        let schedule = PollingService.ProviderSchedule(interval: 600, lastFetched: lastFetch)
        XCTAssertTrue(schedule.isDue(now: Date()))
    }

    // MARK: - Idle / Wake

    func testIsIdle_initially_notIdle() async {
        // Default idleTimeout is 540s. Right after init, lastActivity = now, so not idle.
        let service = PollingService(idleTimeout: 540)
        let idle = await service.isIdle
        XCTAssertFalse(idle)
    }

    // MARK: - Idle cadence

    /// Idle polling must slow down, not stop: a network provider fetched 5 min ago is due
    /// on its own 3-min interval but not under the 15 min idle floor.
    func testProviderSchedule_idleFloor_delaysDueness() {
        let fetched = Date().addingTimeInterval(-300)
        let schedule = PollingService.ProviderSchedule(interval: 180, lastFetched: fetched)
        XCTAssertTrue(schedule.isDue(now: Date()))
        XCTAssertFalse(schedule.isDue(now: Date(), idleInterval: 900))
    }

    func testProviderSchedule_idleFloor_dueOnceFloorElapsed() {
        let schedule = PollingService.ProviderSchedule(interval: 60, lastFetched: Date().addingTimeInterval(-901))
        XCTAssertTrue(schedule.isDue(now: Date(), idleInterval: 900))
    }

    /// Local-file providers (Codex, Gemini, web pools at 60 s) cost nothing to read, so
    /// idle mode must not hold them to the 15-min floor (audit A5).
    func testIdleFloor_doesNotApplyToLocalProviders() {
        let fetched = Date().addingTimeInterval(-61)
        let codex = PollingService.ProviderSchedule(interval: 60, lastFetched: fetched)
        let claude = PollingService.ProviderSchedule(interval: 180, lastFetched: fetched)
        XCTAssertTrue(codex.isDue(now: Date(), idleInterval: 900))
        XCTAssertFalse(claude.isDue(now: Date(), idleInterval: 900))
    }

    /// The idle floor never makes a slow provider poll faster than its own interval.
    func testProviderSchedule_idleFloor_doesNotSpeedUpSlowProvider() {
        let schedule = PollingService.ProviderSchedule(interval: 3600, lastFetched: Date().addingTimeInterval(-1000))
        XCTAssertFalse(schedule.isDue(now: Date(), idleInterval: 900))
    }

    /// Going idle must not end the loop (the old behaviour froze numbers for good).
    func testLoop_staysRunningWhenIdle() async {
        let service = PollingService(idleTimeout: 0, idleInterval: 900)
        await service.registerProvider(.claude, interval: 60)
        await service.start { _ in }
        try? await Task.sleep(for: .milliseconds(100))
        let idle = await service.isIdle
        let running = await service.isRunning
        XCTAssertTrue(idle)
        XCTAssertTrue(running)
        await service.stop()
    }

    // MARK: - Popover-open refresh

    func testClaimStaleProviders_returnsOnlyDueAndMarksThemFetched() async {
        let service = PollingService()
        await service.registerProvider(.claude, interval: 600)
        await service.registerProvider(.codex, interval: 60)
        // Never fetched -> both due on first claim.
        let first = await service.claimStaleProviders()
        XCTAssertEqual(Set(first), [.claude, .codex])
        // Claiming marks them fetched, so an immediate second open fetches nothing.
        let second = await service.claimStaleProviders()
        XCTAssertTrue(second.isEmpty)
        // Later, only the short-interval provider is stale again.
        let later = await service.claimStaleProviders(now: Date().addingTimeInterval(120))
        XCTAssertEqual(later, [.codex])
    }

    // MARK: - A7: one slow provider must not hold up the rest

    func testSlowProvider_doesNotDelayOthers() async {
        let service = PollingService(idleTimeout: 600)
        await service.registerProvider(.claude, interval: 180)
        await service.registerProvider(.codex, interval: 60)

        let codexTicked = expectation(description: "Codex ticks while Claude is still fetching")
        await service.start { id in
            if id == .claude {
                try? await Task.sleep(for: .seconds(2))
            } else {
                codexTicked.fulfill()
            }
        }
        await fulfillment(of: [codexTicked], timeout: 0.5)
        await service.stop()
    }

    func testHungProvider_doesNotStopLaterTicks_andIsNotStacked() async {
        let service = PollingService(idleTimeout: 600, tickInterval: 0.05)
        await service.registerProvider(.claude, interval: 0)
        await service.registerProvider(.codex, interval: 0)

        let claudeCalls = Counter()
        let codexCalls = Counter()
        let codexKeepsTicking = expectation(description: "Codex keeps polling past a hung Claude")
        codexKeepsTicking.assertForOverFulfill = false
        await service.start { id in
            if id == .claude {
                _ = claudeCalls.next()
                try? await Task.sleep(for: .seconds(30)) // effectively hung
            } else if codexCalls.next() >= 3 {
                codexKeepsTicking.fulfill()
            }
        }
        await fulfillment(of: [codexKeepsTicking], timeout: 2)
        await service.stop()
        XCTAssertEqual(claudeCalls.next(), 1, "a provider still fetching must not be started again")
    }
}
