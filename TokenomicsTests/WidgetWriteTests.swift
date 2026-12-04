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

    func testWrite_identicalPayload_doesNotRewrite() throws {
        let synced: [ProviderId: Date] = [.claude: Date(timeIntervalSince1970: 1_800_000_000)]
        XCTAssertTrue(WidgetDataStore.write(providers: [(.claude, snapshot(40))], syncedAt: synced, to: fileURL))
        let firstWrite = try FileManager.default.attributesOfItem(atPath: fileURL.path)[.modificationDate] as? Date

        XCTAssertFalse(WidgetDataStore.write(providers: [(.claude, snapshot(40))], syncedAt: synced, to: fileURL),
                       "an unchanged payload must not be rewritten (nor reload timelines)")
        let secondWrite = try FileManager.default.attributesOfItem(atPath: fileURL.path)[.modificationDate] as? Date
        XCTAssertEqual(firstWrite, secondWrite)

        XCTAssertTrue(WidgetDataStore.write(providers: [(.claude, snapshot(41))], syncedAt: synced, to: fileURL))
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
