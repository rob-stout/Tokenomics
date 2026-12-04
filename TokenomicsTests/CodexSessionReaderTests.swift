import XCTest
@testable import Tokenomics

/// Session-file selection and tail reading for Codex (audit A2, A3, M3-4, A2-1).
/// Every test writes its own rollout files under a temp `.codex/sessions` folder.
final class CodexSessionReaderTests: XCTestCase {

    private var home: URL!
    private let resetsAt = Date().addingTimeInterval(3600).timeIntervalSince1970

    override func setUpWithError() throws {
        home = FileManager.default.temporaryDirectory
            .appendingPathComponent("codex-reader-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: home)
    }

    // MARK: - Fixtures

    private func rateLimitLine(percent: Double, at timestamp: String, limitId: String = "codex") -> String {
        #"{"timestamp":"\#(timestamp)","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"limit_id":"\#(limitId)","primary":{"used_percent":\#(percent),"window_minutes":300,"resets_at":\#(resetsAt)},"secondary":null,"plan_type":"plus"}}}"#
    }

    private func tokenCountLineWithoutLimits(at timestamp: String) -> String {
        #"{"timestamp":"\#(timestamp)","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":10},"model_context_window":1000},"rate_limits":null}}"#
    }

    private func toolOutputLine(bytes: Int) -> String {
        #"{"type":"response_item","payload":{"output":""# + String(repeating: "a", count: bytes) + #""}}"#
    }

    @discardableResult
    private func writeSession(day: String, name: String, lines: [String], modified: Date) throws -> URL {
        let folder = home.appendingPathComponent(".codex/sessions/\(day)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(name)
        try Data((lines.joined(separator: "\n") + "\n").utf8).write(to: url)
        try FileManager.default.setAttributes([.modificationDate: modified], ofItemAtPath: url.path)
        return url
    }

    private func fetchPercent(_ provider: CodexProvider) async throws -> Double {
        try await provider.fetchUsage().shortWindow.utilization
    }

    // MARK: - A2: pick by last write, not by name

    func testCodex_prefersMostRecentlyWrittenSession() async throws {
        let now = Date()
        // Started earlier (older name, older day folder) but still being written.
        try writeSession(day: "2026/03/02", name: "rollout-2026-03-02T16-45-00-a.jsonl",
                         lines: [rateLimitLine(percent: 70, at: "2026-03-03T15:59:00.000Z")],
                         modified: now)
        // Newer name, finished earlier.
        try writeSession(day: "2026/03/03", name: "rollout-2026-03-03T16-54-00-b.jsonl",
                         lines: [rateLimitLine(percent: 20, at: "2026-03-03T10:30:00.000Z")],
                         modified: now.addingTimeInterval(-3600))

        let percent = try await fetchPercent(CodexProvider(home: home))
        XCTAssertEqual(percent, 70, accuracy: 0.001)
    }

    func testCodex_comparesEventTimes_notJustFileTimes() async throws {
        let now = Date()
        // Written last (a big tool output) but its last rate-limit event is older.
        try writeSession(day: "2026/03/03", name: "rollout-a.jsonl",
                         lines: [rateLimitLine(percent: 30, at: "2026-03-03T10:00:00Z")],
                         modified: now)
        try writeSession(day: "2026/03/03", name: "rollout-b.jsonl",
                         lines: [rateLimitLine(percent: 55, at: "2026-03-03T10:20:00Z")],
                         modified: now.addingTimeInterval(-60))

        let percent = try await fetchPercent(CodexProvider(home: home))
        XCTAssertEqual(percent, 55, accuracy: 0.001)
    }

    // MARK: - A3: tail starting mid-character

    func testCodex_tailStartingMidCharacter_stillParses() async throws {
        let rateLimit = rateLimitLine(percent: 64, at: "2026-03-03T10:00:00Z")
        let boxRun = 6000 // "─" is 3 bytes, so 18,000 bytes: the 16 KB cut lands inside it
        // Pad with 0–2 ASCII bytes so the cut lands on the 2nd byte of a "─".
        let tailBytes = rateLimit.utf8.count + 2 // two newlines
        let fixedBytes: Int = 3 * boxRun + tailBytes - 16_384
        var padding = 0
        while (fixedBytes + padding) % 3 != 1 { padding += 1 }
        let filler = String(repeating: "─", count: boxRun) + String(repeating: "y", count: padding)
        let url = try writeSession(day: "2026/03/03", name: "rollout-utf8.jsonl",
                                   lines: [filler, rateLimit], modified: Date())

        // Sanity: the old strict decode of this tail fails.
        let data = try Data(contentsOf: url)
        XCTAssertNil(String(data: data.suffix(16_384), encoding: .utf8))

        let percent = try await fetchPercent(CodexProvider(home: home))
        XCTAssertEqual(percent, 64, accuracy: 0.001)
    }

    // MARK: - A3 / M3-4: rate-limit line outside the 16 KB tail

    func testCodex_rateLimitLineOutsideTail_widensWindow() async throws {
        try writeSession(day: "2026/03/03", name: "rollout-wide.jsonl",
                         lines: [rateLimitLine(percent: 93, at: "2026-03-03T10:00:00Z"),
                                 toolOutputLine(bytes: 20_000)],
                         modified: Date())
        let percent = try await fetchPercent(CodexProvider(home: home))
        XCTAssertEqual(percent, 93, accuracy: 0.001)
    }

    func testCodex_tokenCountWithoutMainLimitInTail_keepsWindow() async throws {
        try writeSession(day: "2026/03/03", name: "rollout-m34.jsonl",
                         lines: [rateLimitLine(percent: 93, at: "2026-03-03T10:00:00Z"),
                                 toolOutputLine(bytes: 20_000),
                                 rateLimitLine(percent: 5, at: "2026-03-03T10:01:00Z", limitId: "codex_bengalfox"),
                                 tokenCountLineWithoutLimits(at: "2026-03-03T10:02:00Z")],
                         modified: Date())
        let snapshot = try await CodexProvider(home: home).fetchUsage()
        XCTAssertEqual(snapshot.shortWindow.utilization, 93, accuracy: 0.001)
        XCTAssertNil(snapshot.shortWindow.sublabelOverride)
        XCTAssertEqual(snapshot.planLabel, "Plus", "plan must not flip to Free")
    }

    // MARK: - A2-1: never step back to an older reading

    func testCodex_neverStepsBackToOlderReading() async throws {
        let provider = CodexProvider(home: home)
        try writeSession(day: "2026/03/03", name: "rollout-1.jsonl",
                         lines: [rateLimitLine(percent: 92, at: "2026-03-03T12:00:00Z")],
                         modified: Date().addingTimeInterval(-30))
        let first = try await fetchPercent(provider)
        XCTAssertEqual(first, 92, accuracy: 0.001)

        // A file written later whose only reading is older (e.g. a resumed old session).
        try writeSession(day: "2026/03/01", name: "rollout-old.jsonl",
                         lines: [rateLimitLine(percent: 3, at: "2026-03-01T08:00:00Z")],
                         modified: Date())
        let second = try await fetchPercent(provider)
        XCTAssertEqual(second, 92, accuracy: 0.001, "a stale reading must not produce a false drop")
    }

    func testCodex_noSessions_isZeroWithMessage() async throws {
        let snapshot = try await CodexProvider(home: home).fetchUsage()
        XCTAssertEqual(snapshot.shortWindow.utilization, 0)
        XCTAssertEqual(snapshot.shortWindow.sublabelOverride, "No active session")
    }
}
