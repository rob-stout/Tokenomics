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
}
