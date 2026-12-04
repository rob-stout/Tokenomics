import XCTest
@testable import Tokenomics

/// Gemini CLI daily counting (audit A9: DST reset time, A10: only today's files,
/// lenient per-message decode). Uses a temp `.gemini` folder.
final class GeminiSessionReaderTests: XCTestCase {

    private var home: URL!
    private var preserved: PreservedDefaults?

    override func setUpWithError() throws {
        home = FileManager.default.temporaryDirectory.appendingPathComponent("gemini-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        preserved = PreservedDefaults(keys: ["geminiPlan"])
    }

    override func tearDownWithError() throws {
        preserved?.restore()
        try? FileManager.default.removeItem(at: home)
    }

    private static let iso: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private func writeSession(_ name: String, messages: [String], modified: Date) throws {
        let chats = home.appendingPathComponent(".gemini/tmp/project/chats")
        try FileManager.default.createDirectory(at: chats, withIntermediateDirectories: true)
        let url = chats.appendingPathComponent(name)
        try Data(#"{"messages":[\#(messages.joined(separator: ","))]}"#.utf8).write(to: url)
        try FileManager.default.setAttributes([.modificationDate: modified], ofItemAtPath: url.path)
    }

    private func geminiMessage(at date: Date, tokens: Int = 100) -> String {
        #"{"type":"gemini","timestamp":"\#(Self.iso.string(from: date))","tokens":{"total":\#(tokens)}}"#
    }

    // MARK: - A9

    func testNextMidnight_onFallBackDay_isMidnightNotElevenPM() throws {
        let midnight = GeminiProvider.midnightPacific(for: try XCTUnwrap(Self.iso.date(from: "2026-11-01T12:00:00.000Z")))
        let next = GeminiProvider.nextMidnightPacific(after: midnight)
        XCTAssertEqual(next, Self.iso.date(from: "2026-11-02T08:00:00.000Z"), "00:00 PST = 08:00 UTC")
    }

    func testNextMidnight_onSpringForwardDay_isMidnightNotOneAM() throws {
        let midnight = GeminiProvider.midnightPacific(for: try XCTUnwrap(Self.iso.date(from: "2026-03-08T20:00:00.000Z")))
        let next = GeminiProvider.nextMidnightPacific(after: midnight)
        XCTAssertEqual(next, Self.iso.date(from: "2026-03-09T07:00:00.000Z"), "00:00 PDT = 07:00 UTC")
    }

    // MARK: - A10

    func testGemini_ignoresFilesModifiedBeforeMidnight_andBadMessages() async throws {
        SettingsService.geminiPlan = .free
        let now = Date()
        let midnight = GeminiProvider.midnightPacific(for: now)
        // Today's file: one good message, one with no timestamp (must not drop the file).
        try writeSession("session-today.json",
                         messages: [geminiMessage(at: now), #"{"type":"gemini","tokens":{"total":5}}"#],
                         modified: now)
        // Last written before midnight: never read, whatever it contains.
        try writeSession("session-old.json",
                         messages: [geminiMessage(at: now), geminiMessage(at: now)],
                         modified: midnight.addingTimeInterval(-60))

        let snapshot = try await GeminiProvider(home: home).fetchUsage()
        XCTAssertEqual(snapshot.longWindow?.sublabelOverride?.hasPrefix("1 of "), true,
                       "only today's file counts, minus its undecodable message")
    }
}
