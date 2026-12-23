import XCTest
@testable import Tokenomics

final class GrokBotProviderTests: XCTestCase {
    private func status(_ json: String) throws -> SandUsageStatus {
        try JSONDecoder().decode(SandUsageStatus.self, from: Data(json.utf8))
    }

    /// Live 2026-12-23, free account out of Grok Bot usage: no usagePercent, no
    /// hasAvailableUsage (proto3 JSON drops false) → the bar is full.
    func testOutOfUsageReadsFull() throws {
        let snap = GrokBotProvider.mapToSnapshot(try status("""
            {"currentPeriodStart":"2026-12-23T16:10:15.372Z","nextResetTimestampUtc":"2026-12-30T16:10:15.372Z",
             "grokPlanLabel":"Grok Bot Plan","cursorPlanName":"Free","includedLimitZero":true}
            """))
        XCTAssertEqual(snap.shortWindow.utilization, 100)
        XCTAssertEqual(snap.shortWindow.windowDuration, 7 * 24 * 3600, accuracy: 1)
        let reset = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-30T16:10:15Z"))
        XCTAssertEqual(snap.shortWindow.resetsAt.timeIntervalSince(reset), 0.372, accuracy: 0.01)
        XCTAssertEqual(snap.planLabel, "Free") // the generic "Grok Bot Plan" gives way to Cursor's plan
        XCTAssertNil(snap.longWindow)
    }

    func testUsageLeftUsesThePercent() throws {
        let snap = GrokBotProvider.mapToSnapshot(try status("""
            {"usagePercent":42,"hasAvailableUsage":true,"currentPeriodStart":"2026-12-23T16:10:15Z",
             "nextResetTimestampUtc":"2026-12-30T16:10:15Z","grokPlanLabel":"SuperGrok"}
            """))
        XCTAssertEqual(snap.shortWindow.utilization, 42)
        XCTAssertEqual(snap.planLabel, "SuperGrok")
    }

    func testUsageLeftWithNoPercentIsZero() throws {
        let snap = GrokBotProvider.mapToSnapshot(try status(#"{"hasAvailableUsage":true}"#))
        XCTAssertEqual(snap.shortWindow.utilization, 0)
        XCTAssertEqual(snap.shortWindow.resetsAt, .distantFuture) // no period: no countdown, no pace dot
        XCTAssertEqual(snap.shortWindow.windowDuration, 0)
    }

    func testGrokBotIsAGrokPool() {
        XCTAssertEqual(ProviderId.grokBot.brand, .grok)
        XCTAssertEqual(BrandId.grok.orderedPools, [.grok, .grokBot])
    }
}
