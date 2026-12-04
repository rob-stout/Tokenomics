import XCTest
@testable import Tokenomics

/// M3-6 and B2-4: what the small widget shows for its configured provider,
/// and the reset line under its rings.
final class SmallWidgetResolutionTests: XCTestCase {

    private typealias Entry = WidgetDataStore.WidgetSnapshot.ProviderEntry
    private typealias Window = WidgetDataStore.WidgetSnapshot.WindowEntry

    private func window(_ utilization: Double, resetsIn interval: TimeInterval, override: String? = nil) -> Window {
        Window(label: "5-Hour Window", utilization: utilization,
               resetsAt: Date().addingTimeInterval(interval), windowDuration: 5 * 3600,
               sublabelOverride: override)
    }

    private func entry(_ id: String, _ utilization: Double) -> Entry {
        Entry(id: id, displayName: id, shortLabel: "5h", shortWindow: window(utilization, resetsIn: 3600),
              longWindow: nil, planLabel: "Pro")
    }

    // MARK: - Resolution (M3-6)

    func testSelectedProviderMissing_isMissingSelection_notNoData() {
        let result = SmallWidgetView.resolve(selection: .cursor, providers: [entry("claude", 40)])
        guard case .missingSelection(let selection) = result else {
            return XCTFail("expected .missingSelection, got \(result)")
        }
        XCTAssertEqual(selection, .cursor)
        XCTAssertEqual(selection.displayName, "Cursor")
    }

    func testNoProviders_isNoData() {
        guard case .noData = SmallWidgetView.resolve(selection: .cursor, providers: []) else {
            return XCTFail("expected .noData")
        }
        guard case .noData = SmallWidgetView.resolve(selection: .smart, providers: nil) else {
            return XCTFail("expected .noData")
        }
    }

    func testSmart_picksHighestShortWindow() {
        let result = SmallWidgetView.resolve(selection: .smart,
                                             providers: [entry("claude", 40), entry("codex", 70)])
        guard case .provider(let provider) = result else { return XCTFail("expected .provider") }
        XCTAssertEqual(provider.id, "codex")
    }

    func testSpecificSelection_present() {
        let result = SmallWidgetView.resolve(selection: .claude,
                                             providers: [entry("codex", 70), entry("claude", 40)])
        guard case .provider(let provider) = result else { return XCTFail("expected .provider") }
        XCTAssertEqual(provider.id, "claude")
    }

    // MARK: - Reset line (B2-4)

    func testResetPassed_saysResettingNow() {
        XCTAssertEqual(SmallWidgetView.resetLine(for: window(95, resetsIn: -600)), "Resetting now")
    }

    func testUnderADay_keepsCountdown() {
        XCTAssertEqual(SmallWidgetView.resetLine(for: window(20, resetsIn: 2 * 3600 + 15 * 60 + 30)),
                       "Resets in 2h 15m")
    }

    func testDayAway_readsAsDayNotDuration() {
        let line = SmallWidgetView.resetLine(for: window(20, resetsIn: 30 * 3600))
        XCTAssertFalse(line.contains("Resets in"), line)
        XCTAssertTrue(line.hasPrefix("Resets "), line)
    }

    func testOverride_replacesWholeLine() {
        XCTAssertEqual(SmallWidgetView.resetLine(for: window(0, resetsIn: 3600, override: "No session")),
                       "No session")
    }
}
