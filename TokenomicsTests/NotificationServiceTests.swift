import XCTest
import UserNotifications
@testable import Tokenomics

// MARK: - Fake center

/// Records what the service would post, and reports permission as granted, so
/// tests can count alerts without any real banner appearing.
final class FakeNotificationCenter: NotificationCenterProtocol, @unchecked Sendable {
    private let lock = NSLock()
    private var added: [(identifier: String, title: String)] = []

    var identifiers: [String] { lock.withLock { added.map(\.identifier) } }
    var titles: [String] { lock.withLock { added.map(\.title) } }

    func add(_ request: UNNotificationRequest) async throws {
        let entry = (request.identifier, request.content.title)
        lock.withLock { added.append(entry) }
    }

    func authorizationStatus() async -> UNAuthorizationStatus { .authorized }

    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool { true }
}

/// Answers the next permission check slowly: the first of two deliveries fired back
/// to back is then still waiting when the second one starts, which is exactly when
/// unordered deliveries post out of order.
final class SlowPermissionCenter: NotificationCenterProtocol, @unchecked Sendable {
    let inner = FakeNotificationCenter()
    private let lock = NSLock()
    private var slowNext = false

    func slowDownNextPermissionCheck() { lock.withLock { slowNext = true } }

    func add(_ request: UNNotificationRequest) async throws { try await inner.add(request) }

    func authorizationStatus() async -> UNAuthorizationStatus {
        let slow = lock.withLock { () -> Bool in
            defer { slowNext = false }
            return slowNext
        }
        if slow { try? await Task.sleep(for: .milliseconds(100)) }
        return .authorized
    }

    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool { true }
}

// MARK: - NotificationService Hysteresis Tests
//
// Every service that could fire gets a FakeNotificationCenter, so the tests
// count real `add` calls and never post a banner from the test host.

@MainActor
final class NotificationServiceTests: XCTestCase {

    // Tests write alert settings; put the real app's back afterwards.
    private var preserved: PreservedDefaults?
    private var center = FakeNotificationCenter()

    override func setUp() async throws {
        try await super.setUp()
        preserved = PreservedDefaults(keys: PreservedDefaults.notificationKeys)
        center = FakeNotificationCenter()
    }

    override func tearDown() async throws {
        preserved?.restore()
        preserved = nil
        try await super.tearDown()
    }

    // MARK: - Helpers

    private func makeSnapshot(
        utilization: Double,
        longWindow: Double? = nil,
        resetsAt: Date = Date().addingTimeInterval(3600)
    ) -> ProviderUsageSnapshot {
        let longUsage: WindowUsage? = longWindow.map {
            WindowUsage(
                label: "7-Day Window",
                utilization: $0,
                resetsAt: Date().addingTimeInterval(7 * 24 * 3600),
                windowDuration: 7 * 24 * 3600
            )
        }
        return ProviderUsageSnapshot(
            shortWindow: WindowUsage(
                label: "5-Hour Window",
                utilization: utilization,
                resetsAt: resetsAt,
                windowDuration: 5 * 3600
            ),
            longWindow: longUsage,
            planLabel: "Pro",
            extraUsage: nil,
            creditsBalance: nil
        )
    }

    private func writeNotificationConfig(threshold: Int, isEnabled: Bool = true) {
        let config = SettingsService.NotificationConfig(isEnabled: isEnabled, threshold: threshold)
        SettingsService.setNotificationConfig(config, for: .claude)
    }

    private func makeService() -> NotificationService {
        NotificationService(notificationCenter: center)
    }

    /// Evaluates each value back to back, as overlapping fetches can, then waits for
    /// the deliveries to land. Deliveries are ordered, so no wait between values.
    private func run(
        _ service: NotificationService,
        _ values: [Double],
        provider: ProviderId = .claude,
        resetsAt: Date = Date().addingTimeInterval(3600),
        connection: ProviderConnectionState = .connected(plan: "Pro")
    ) async {
        for value in values {
            service.evaluate(providerId: provider,
                             snapshot: makeSnapshot(utilization: value, resetsAt: resetsAt),
                             connection: connection)
        }
        await service.waitForDeliveries()
    }

    // MARK: - Hysteresis: idle → alerted

    /// At exactly the threshold one alert fires; staying above doesn't fire again.
    func testHysteresis_atThreshold_transitions_idleToAlerted() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.alertWindow = .short
        await run(makeService(), [80, 85])
        XCTAssertEqual(center.identifiers, ["claude_short_alert"])
        XCTAssertEqual(center.titles, ["Claude 5-Hour Window at 80%"])
    }

    /// Below threshold → nothing; the next crossing fires.
    func testHysteresis_belowThreshold_staysIdle() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.alertWindow = .short
        let service = makeService()
        await run(service, [79.9])
        XCTAssertTrue(center.identifiers.isEmpty)
        await run(service, [90])
        XCTAssertEqual(center.identifiers.count, 1)
    }

    /// Threshold 80 → floor 70. Dropping to 71 doesn't re-arm, so 85 stays quiet.
    func testHysteresis_noRearmAboveFloor() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.alertWindow = .short
        await run(makeService(), [80, 71, 85])
        XCTAssertEqual(center.identifiers.count, 1)
    }

    /// Dropping below the floor re-arms, so the next crossing fires again.
    func testHysteresis_belowFloor_rearmsForNextCrossing() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.alertWindow = .short
        await run(makeService(), [80, 69, 80])
        XCTAssertEqual(center.identifiers.count, 2)
    }

    /// Two alerts fired back to back post in the order they were fired, even when
    /// the first one's permission check is the slow one.
    func testBackToBackAlerts_postInOrder() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.alertWindow = .short
        let slowCenter = SlowPermissionCenter()
        let service = NotificationService(notificationCenter: slowCenter)
        await service.waitForDeliveries()
        // Let the init's own permission check finish before slowing the next one.
        for _ in 0..<20 { await Task.yield() }
        slowCenter.slowDownNextPermissionCheck()

        for value in [80.0, 100.0] {
            service.evaluate(providerId: .claude, snapshot: makeSnapshot(utilization: value),
                             connection: .connected(plan: "Pro"))
        }
        await service.waitForDeliveries()

        XCTAssertEqual(slowCenter.inner.titles, ["Claude 5-Hour Window at 80%", "Claude 5-Hour Window at 100%"])
    }

    /// Already warned, then hitting 100% says so once.
    func testHysteresis_alertedThenLimit_firesLimitOnce() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.alertWindow = .short
        await run(makeService(), [80, 100, 100])
        XCTAssertEqual(center.titles, ["Claude 5-Hour Window at 80%", "Claude 5-Hour Window at 100%"])
    }

    // MARK: - Disabled provider config

    func testHysteresis_disabledConfig_noTransitions() async {
        writeNotificationConfig(threshold: 80, isEnabled: false)
        SettingsService.alertWindow = .short
        await run(makeService(), [95])
        XCTAssertTrue(center.identifiers.isEmpty)
    }

    // MARK: - Disconnected provider

    func testEvaluate_disconnectedProvider_isNoOp() async {
        writeNotificationConfig(threshold: 80)
        await run(makeService(), [100], connection: .authExpired)
        XCTAssertTrue(center.identifiers.isEmpty)
    }

    // MARK: - Per-provider isolation

    /// One provider's alert doesn't suppress another's.
    func testHysteresis_perProviderIsolation() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.setNotificationConfig(
            SettingsService.NotificationConfig(isEnabled: true, threshold: 80),
            for: .codex
        )
        SettingsService.alertWindow = .short
        let service = makeService()
        await run(service, [80])
        await run(service, [80], provider: .codex)
        XCTAssertEqual(center.identifiers, ["claude_short_alert", "codex_short_alert"])
    }

    // MARK: - Relaunch (B4)

    /// A relaunch (new service) while usage stays above the threshold doesn't repeat the alert.
    func testAlert_notRepeatedAfterRelaunch() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.alertWindow = .short
        let resetsAt = Date().addingTimeInterval(3600)
        await run(makeService(), [85], resetsAt: resetsAt)
        await run(makeService(), [85], resetsAt: resetsAt)
        XCTAssertEqual(center.identifiers.count, 1)
    }

    /// The window reset while the app was quit and usage is above the threshold
    /// in the new window: that's a new alert.
    func testAlert_firesAgainInNewWindowAfterRelaunch() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.alertWindow = .short
        await run(makeService(), [85], resetsAt: Date().addingTimeInterval(-60))
        await run(makeService(), [85], resetsAt: Date().addingTimeInterval(5 * 3600))
        XCTAssertEqual(center.identifiers.count, 2)
    }

    /// A source that keeps reporting a reset time already in the past (no new
    /// window yet) must not re-fire on every poll.
    func testAlert_pastResetTimeRepeated_doesNotRefire() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.alertWindow = .short
        let past = Date().addingTimeInterval(-60)
        let service = makeService()
        await run(service, [85, 85], resetsAt: past)
        await run(makeService(), [85], resetsAt: past)
        XCTAssertEqual(center.identifiers.count, 1)
    }

    /// A rolling window whose reset time creeps forward each poll is the same window.
    func testAlert_rollingResetTime_doesNotRefire() async {
        writeNotificationConfig(threshold: 80)
        SettingsService.alertWindow = .short
        let service = makeService()
        await run(service, [85], resetsAt: Date().addingTimeInterval(3600))
        await run(service, [86], resetsAt: Date().addingTimeInterval(3660))
        await run(makeService(), [87], resetsAt: Date().addingTimeInterval(3720))
        XCTAssertEqual(center.identifiers.count, 1)
    }

    // MARK: - Reset celebration

    private func evaluate(_ service: NotificationService, _ short: Double, long: Double? = nil) {
        service.evaluate(
            providerId: .claude,
            snapshot: makeSnapshot(utilization: short, longWindow: long),
            connection: .connected(plan: "Pro")
        )
    }

    private func freshCelebrationService() -> NotificationService {
        AppDefaults.store.removeObject(forKey: "exhaustedWindows")
        AppDefaults.store.removeObject(forKey: NotificationService.pendingCelebrationKey)
        writeNotificationConfig(threshold: 90)
        return NotificationService()
    }

    /// Hit 100%, then reset → one celebration, consumed once.
    func testCelebration_afterExhaustionReset() {
        let service = freshCelebrationService()
        evaluate(service, 100)
        XCTAssertNil(service.consumePendingCelebration())
        evaluate(service, 3)
        XCTAssertNotNil(service.consumePendingCelebration())
        XCTAssertNil(service.consumePendingCelebration())
    }

    /// Reaching the alert threshold (90) is enough — they don't have to hit 100%.
    func testCelebration_afterThresholdReset() {
        let service = freshCelebrationService()
        evaluate(service, 92)
        evaluate(service, 5)
        XCTAssertNotNil(service.consumePendingCelebration())
    }

    /// An ordinary reset (never reached the threshold) doesn't celebrate.
    func testCelebration_notForOrdinaryReset() {
        let service = freshCelebrationService()
        evaluate(service, 85)
        evaluate(service, 2)
        XCTAssertNil(service.consumePendingCelebration())
    }

    /// A rolling window easing off 100% isn't a reset.
    func testCelebration_notForSmallDrop() {
        let service = freshCelebrationService()
        evaluate(service, 100)
        evaluate(service, 92)
        XCTAssertNil(service.consumePendingCelebration())
    }

    /// Short window resets while the long window is still maxed → still blocked;
    /// celebrate when the long one resets.
    func testCelebration_waitsForEveryMaxedWindow() {
        let service = freshCelebrationService()
        evaluate(service, 100, long: 100)
        evaluate(service, 0, long: 100)
        XCTAssertNil(service.consumePendingCelebration())
        evaluate(service, 10, long: 1)
        XCTAssertNotNil(service.consumePendingCelebration())
    }

    /// Exhaustion survives a relaunch (new service instance).
    func testCelebration_survivesRelaunch() {
        evaluate(freshCelebrationService(), 100)
        let relaunched = NotificationService()
        evaluate(relaunched, 0)
        XCTAssertNotNil(relaunched.consumePendingCelebration())
    }

    /// Every provider that reset since the last popover open is named, in a fixed order.
    func testCelebration_namesEveryResetProvider() {
        let service = freshCelebrationService()
        SettingsService.setNotificationConfig(.init(isEnabled: true, threshold: 90), for: .codex)
        for (id, value) in [(ProviderId.codex, 100.0), (.claude, 100), (.codex, 0), (.claude, 0)] {
            service.evaluate(providerId: id, snapshot: makeSnapshot(utilization: value),
                             connection: .connected(plan: "Pro"))
        }
        let celebration = service.consumePendingCelebration()
        XCTAssertEqual(celebration?.resets.map(\.providerId), [.claude, .codex])
        XCTAssertEqual(celebration?.title, "Claude and Codex CLI are ready again")
        XCTAssertEqual(celebration?.subtitle, "Your usage reset. Ready to build!")
    }

    func testCelebrationText_singleAndMany() {
        let one = ResetCelebration(resets: [.init(providerId: .claude, windowLabel: "5-Hour Window")])
        XCTAssertEqual(one.title, "Claude is ready again")
        XCTAssertEqual(one.subtitle, "Your 5-Hour Window reset. Ready to build!")

        let four = ResetCelebration(resets: [ProviderId.claude, .codex, .gemini, .copilot].map {
            .init(providerId: $0, windowLabel: "x")
        })
        XCTAssertEqual(four.title,
                       "\(ProviderId.claude.poolLabel), \(ProviderId.codex.poolLabel) + 2 more are ready again")
    }

    /// B9: with this provider's alerts switched off, a reset after exhaustion
    /// queues no celebration screen and posts no banner.
    func testCelebration_skippedWhenAlertsOff() async {
        AppDefaults.store.removeObject(forKey: "exhaustedWindows")
        AppDefaults.store.removeObject(forKey: NotificationService.pendingCelebrationKey)
        writeNotificationConfig(threshold: 90, isEnabled: false)
        let service = makeService()
        await run(service, [95, 10])
        XCTAssertNil(service.consumePendingCelebration())
        XCTAssertTrue(center.identifiers.isEmpty)
    }

    /// With alerts on, the reset posts the "ready again" banner too.
    func testCelebration_postsResetBannerWhenAlertsOn() async {
        AppDefaults.store.removeObject(forKey: "exhaustedWindows")
        writeNotificationConfig(threshold: 90)
        SettingsService.alertWindow = .short
        let service = makeService()
        await run(service, [95, 10])
        XCTAssertNotNil(service.consumePendingCelebration())
        XCTAssertEqual(center.identifiers, ["claude_short_alert", "claude_reset"])
    }

    // MARK: - Alert body

    func testAlertBody_belowLimit_warns() {
        XCTAssertEqual(NotificationService.usageAlertBody(resetText: "Resets in 2h", utilization: 90),
                       "You may hit your limit soon.\nResets in 2h")
    }

    func testAlertBody_atLimit_saysLimitHit() {
        XCTAssertEqual(NotificationService.usageAlertBody(resetText: "Resets in 2h", utilization: 100),
                       "You've hit your usage limit.\nResets in 2h")
    }
}
