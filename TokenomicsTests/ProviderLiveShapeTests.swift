import XCTest
@testable import Tokenomics

/// Shapes and edge cases seen on live accounts on 2026-11-30.
final class ProviderLiveShapeTests: XCTestCase {

    private func usageDecoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let string = try decoder.singleValueContainer().decode(String.self)
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let d = f.date(from: string) { return d }
            f.formatOptions = [.withInternetDateTime]
            return f.date(from: string) ?? .distantPast
        }
        return decoder
    }

    // MARK: Claude — per-model weekly limits live only in `limits`

    func testClaudeScopedWeeklyBecomesFableWeeklyBar() throws {
        let json = """
        {"five_hour":{"utilization":12.0,"resets_at":"2026-11-30T21:49:59.631262+00:00"},
         "seven_day":{"utilization":4.0,"resets_at":"2026-12-07T06:00:00.631318+00:00"},
         "extra_usage":{"is_enabled":false},
         "limits":[
          {"kind":"session","percent":12,"resets_at":"2026-11-30T21:49:59.631262+00:00","scope":null},
          {"kind":"weekly_all","percent":4,"resets_at":"2026-12-07T06:00:00.631318+00:00","scope":null},
          {"kind":"weekly_scoped","percent":7,"resets_at":"2026-12-07T06:00:00+00:00",
           "scope":{"model":{"id":null,"display_name":"Fable"},"surface":null}}]}
        """
        let data = try usageDecoder().decode(UsageData.self, from: Data(json.utf8))
        let bars = try XCTUnwrap(ClaudeProvider.scopedWeeklyWindows(data.limits))
        XCTAssertEqual(bars.map(\.label), ["Fable Weekly"])
        XCTAssertEqual(bars[0].utilization, 7)
        XCTAssertNil(bars[0].sublabelOverride)
    }

    func testClaudeOlderResponseWithoutLimitsHasNoExtraBars() throws {
        let json = #"{"five_hour":{"utilization":1,"resets_at":null},"seven_day":{"utilization":2,"resets_at":null}}"#
        let data = try usageDecoder().decode(UsageData.self, from: Data(json.utf8))
        XCTAssertNil(ClaudeProvider.scopedWeeklyWindows(data.limits))
    }

    // MARK: Codex — a session file weeks old must not keep its percentage

    func testCodexExpiredWindowShowsEmpty() throws {
        let json = #"{"used_percent":86.0,"window_minutes":43200,"resets_at":1789956079}"#
        let w = try JSONDecoder().decode(CodexRateLimitWindow.self, from: Data(json.utf8))
        let bar = CodexProvider.window(w, now: Date(timeIntervalSince1970: 1_796_000_000))
        XCTAssertEqual(bar.utilization, 0)
        XCTAssertEqual(bar.sublabelOverride, "No recent Codex session")
    }

    func testCodexCurrentWindowKeepsItsPercentage() throws {
        let json = #"{"used_percent":42.0,"window_minutes":300,"resets_at":1796001000}"#
        let w = try JSONDecoder().decode(CodexRateLimitWindow.self, from: Data(json.utf8))
        let bar = CodexProvider.window(w, now: Date(timeIntervalSince1970: 1_796_000_000))
        XCTAssertEqual(bar.utilization, 42)
        XCTAssertNil(bar.sublabelOverride)
    }

    // MARK: Reset text — a date, not a weekday, once the reset is a week or more away

    func testLongResetShowsADate() {
        let resets = Date().addingTimeInterval(20 * 86400)
        let w = WindowUsage(label: "Monthly", utilization: 10, resetsAt: resets, windowDuration: 30 * 86400)
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate("MMM d")
        XCTAssertEqual(w.timeUntilReset, "Resets \(f.string(from: resets))")
    }

    func testResetWithinTheWeekShowsAWeekday() {
        let resets = Date().addingTimeInterval(3 * 86400 + 3600)
        let w = WindowUsage(label: "Weekly", utilization: 10, resetsAt: resets, windowDuration: 7 * 86400)
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate("EEEE")
        XCTAssertEqual(w.timeUntilReset, "Resets \(f.string(from: resets))")
    }

    // MARK: Gemini CLI — personal Google logins stopped working in June 2026

    func testGeminiPersonalLoginIsDetected() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("settings.json")
        try Data(#"{"security":{"auth":{"selectedType":"oauth-personal"}}}"#.utf8).write(to: file)
        XCTAssertTrue(GeminiProvider.isPersonalGoogleLogin(settingsFile: file))
        try Data(#"{"security":{"auth":{"selectedType":"gemini-api-key"}}}"#.utf8).write(to: file)
        XCTAssertFalse(GeminiProvider.isPersonalGoogleLogin(settingsFile: file))
        XCTAssertFalse(GeminiProvider.isPersonalGoogleLogin(settingsFile: dir.appendingPathComponent("missing.json")))
    }
}

extension ProviderLiveShapeTests {
    func testOverrideCanCarryALiveResetCountdown() {
        let resets = Date().addingTimeInterval(2 * 3600 + 40 * 60 + 30)
        let w = WindowUsage(label: "AI Credits", utilization: 0.2, resetsAt: resets, windowDuration: 30 * 86400,
                            sublabelOverride: "3 / 1,500 credits used", showsResetWithOverride: true)
        XCTAssertEqual(w.timeUntilReset, "3 / 1,500 credits used · resets in 2h 40m")
        let plain = WindowUsage(label: "AI Credits", utilization: 0.2, resetsAt: resets, windowDuration: 30 * 86400,
                                sublabelOverride: "3 / 1,500 credits used")
        XCTAssertEqual(plain.timeUntilReset, "3 / 1,500 credits used")
    }
}

extension ProviderLiveShapeTests {
    func testEmptyCodexIsDroppedNextToALiveChatGPTReading() {
        let empty = ProviderUsageSnapshot(
            shortWindow: WindowUsage(label: "Monthly", utilization: 0, resetsAt: .distantFuture, windowDuration: 2_592_000,
                                     sublabelOverride: "No recent Codex session"),
            longWindow: nil, planLabel: "Free", extraUsage: nil, creditsBalance: nil)
        let live = ProviderUsageSnapshot(
            shortWindow: WindowUsage(label: "Thinking", utilization: 0, resetsAt: Date().addingTimeInterval(3600), windowDuration: 0),
            longWindow: nil, planLabel: "Free", extraUsage: nil, creditsBalance: nil)
        let pairs: [(ProviderId, ProviderUsageSnapshot?)] = [(.chatgpt, live), (.codex, empty)]
        XCTAssertEqual(PopoverView.withoutEmptyCodex(pairs, usage: { $0 }).map(\.0), [.chatgpt])
        // Alone, Codex stays (it's all there is to show).
        XCTAssertEqual(PopoverView.withoutEmptyCodex([(.codex, empty)], usage: { $0 }).map(\.0), [.codex])
    }
}
