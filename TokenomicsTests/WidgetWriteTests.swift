import XCTest
@testable import Tokenomics

/// Widget file writes (audit A6 / B5): no rewrite or reload when nothing changed, and
/// the "updated" time is the age of the data, not the time of the write.
final class WidgetWriteTests: XCTestCase {

    private var fileURL: URL!

    override func setUp() {
        super.setUp()
        fileURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("widget-write-\(UUID().uuidString)/widget-data.json")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent())
        super.tearDown()
    }

    private func snapshot(_ utilization: Double) -> ProviderUsageSnapshot {
        ProviderUsageSnapshot(
            shortWindow: WindowUsage(label: "5-Hour Window", utilization: utilization,
                                     resetsAt: Date(timeIntervalSince1970: 1_900_000_000), windowDuration: 5 * 3600),
            longWindow: nil, planLabel: "Max", extraUsage: nil, creditsBalance: nil
        )
    }

    /// Real polling stamps a new read time on every fetch, so the times move between
    /// polls here just as they do in the app (R2: a constant time hid that the skip
    /// never fired).
    func testWrite_unchangedNumbers_newReadTime_doesNotRewrite() throws {
        let first = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertTrue(WidgetDataStore.write(providers: [(.claude, snapshot(40))],
                                            syncedAt: [.claude: first], to: fileURL, now: first))
        let firstWrite = try FileManager.default.attributesOfItem(atPath: fileURL.path)[.modificationDate] as? Date

        let nextPoll = first.addingTimeInterval(60)
        XCTAssertFalse(WidgetDataStore.write(providers: [(.claude, snapshot(40))],
                                             syncedAt: [.claude: nextPoll], to: fileURL, now: nextPoll),
                       "an unchanged reading must not be rewritten (nor reload timelines)")
        let secondWrite = try FileManager.default.attributesOfItem(atPath: fileURL.path)[.modificationDate] as? Date
        XCTAssertEqual(firstWrite, secondWrite)
        // The skipped write leaves the older time: the widget never looks fresher than it is.
        XCTAssertEqual(WidgetDataStore.read(from: fileURL)?.updatedAt, first)

        let changedPoll = first.addingTimeInterval(120)
        XCTAssertTrue(WidgetDataStore.write(providers: [(.claude, snapshot(41))],
                                            syncedAt: [.claude: changedPoll], to: fileURL, now: changedPoll))
        XCTAssertEqual(WidgetDataStore.read(from: fileURL)?.updatedAt, changedPoll)
    }

    /// Unchanged numbers still refresh the "updated" time once it's old, so the age the
    /// widget shows doesn't drift far from the truth while polling is healthy.
    func testWrite_unchangedNumbers_refreshesOnceTheAgeIsOld() throws {
        let first = Date(timeIntervalSince1970: 1_800_000_000)
        WidgetDataStore.write(providers: [(.claude, snapshot(40))], syncedAt: [.claude: first], to: fileURL, now: first)

        let justBefore = first.addingTimeInterval(WidgetDataStore.ageRefreshInterval - 1)
        XCTAssertFalse(WidgetDataStore.write(providers: [(.claude, snapshot(40))],
                                             syncedAt: [.claude: justBefore], to: fileURL, now: justBefore))

        let later = first.addingTimeInterval(WidgetDataStore.ageRefreshInterval)
        XCTAssertTrue(WidgetDataStore.write(providers: [(.claude, snapshot(40))],
                                            syncedAt: [.claude: later], to: fileURL, now: later))
        XCTAssertEqual(WidgetDataStore.read(from: fileURL)?.updatedAt, later)
    }

    /// A provider that stopped syncing keeps the snapshot's time at its old read, so an
    /// age refresh can't make its frozen numbers look current.
    func testWrite_ageRefresh_keepsOldestReadTime() throws {
        let stale = Date(timeIntervalSince1970: 1_800_000_000)
        let now = stale.addingTimeInterval(WidgetDataStore.ageRefreshInterval * 2)
        WidgetDataStore.write(providers: [(.claude, snapshot(40)), (.codex, snapshot(10))],
                              syncedAt: [.claude: stale, .codex: now], to: fileURL, now: now)
        XCTAssertEqual(WidgetDataStore.read(from: fileURL)?.updatedAt, stale)
    }

    func testUpdatedAt_isOldestReading() throws {
        let old = Date(timeIntervalSince1970: 1_800_000_000)
        let fresh = old.addingTimeInterval(3600)
        WidgetDataStore.write(providers: [(.claude, snapshot(40)), (.codex, snapshot(10))],
                              syncedAt: [.claude: old, .codex: fresh], to: fileURL)
        let written = try XCTUnwrap(WidgetDataStore.read(from: fileURL))
        XCTAssertEqual(written.updatedAt, old)
        XCTAssertEqual(written.providers.first { $0.id == "codex" }?.lastSynced, fresh)
    }
}
