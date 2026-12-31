import XCTest
@testable import Tokenomics

/// Saves what the Mac code answers for fixed inputs, so the Windows app can be checked
/// against it. Opt-in, because it writes into the repo:
///   TEST_RUNNER_GOLDEN_DIR="$PWD/windows/golden" xcodebuild test -scheme Tokenomics \
///     -only-testing:TokenomicsTests/GoldenExportTests
/// Dates are Unix seconds; null stands for "no reset date" (`.distantFuture`).
final class GoldenExportTests: XCTestCase {

    private static let now = Date(timeIntervalSince1970: 1_798_707_600) // 2026-12-31 09:00 UTC
    private var savedZone: TimeZone!

    override func setUpWithError() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["GOLDEN_DIR"] != nil, "set TEST_RUNNER_GOLDEN_DIR to export")
        try XCTSkipUnless(Locale.current.identifier.hasPrefix("en_US"), "golden data is exported in en_US")
        savedZone = NSTimeZone.default
        NSTimeZone.default = TimeZone(identifier: "UTC")! // Calendar.current follows this
    }

    override func tearDown() {
        if let savedZone { NSTimeZone.default = savedZone }
    }

    private func write(_ name: String, _ cases: [[String: Any]]) throws {
        let dir = URL(fileURLWithPath: ProcessInfo.processInfo.environment["GOLDEN_DIR"]!)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try JSONSerialization.data(withJSONObject: ["locale": "en-US", "cases": cases],
                                              options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        try (data + Data("\n".utf8)).write(to: dir.appendingPathComponent(name + ".json"))
        XCTAssertFalse(cases.isEmpty)
    }

    private func orNull(_ value: Any?) -> Any { value ?? NSNull() }
    private func date(_ d: Date) -> Any { d == .distantFuture ? NSNull() : d.timeIntervalSince1970 }

    private func dump(_ w: WindowUsage) -> [String: Any] {
        ["label": w.label, "utilization": w.utilization, "resetsAt": date(w.resetsAt), "windowDuration": w.windowDuration,
         "sublabelOverride": orNull(w.sublabelOverride), "showsResetWithOverride": orNull(w.showsResetWithOverride)]
    }

    private func dump(_ s: ProviderUsageSnapshot) -> [String: Any] {
        ["shortWindow": dump(s.shortWindow), "longWindow": orNull(s.longWindow.map(dump)), "planLabel": s.planLabel,
         "extraUsage": orNull(s.extraUsage.map { e -> [String: Any] in
             ["isEnabled": e.isEnabled, "monthlyLimitText": e.monthlyLimitFormatted, "usedText": e.usedCreditsFormatted,
              "utilization": orNull(e.utilization)] }),
         "creditsBalance": orNull(s.creditsBalance), "capturedAt": orNull(s.capturedAt.map(date)),
         "estimated": orNull(s.estimated), "extraWindows": orNull(s.extraWindows.map { $0.map(dump) }),
         "usageCredits": orNull(s.usageCredits.map { c -> [String: Any] in
             ["used": c.used, "limit": orNull(c.limit), "currency": c.currency] })]
    }

    // MARK: Names, brands, order

    func testProviders() throws {
        try write("providers", ProviderId.allCases.map { id in
            ["id": id.rawValue, "displayName": id.displayName, "tabLabel": id.tabLabel, "shortLabel": id.shortLabel,
             "poolLabel": id.poolLabel, "brand": id.brand.rawValue, "brandName": id.brand.displayName,
             "brandPools": id.brand.orderedPools.map(\.rawValue), "companyTitle": AIConnectionsLayout.companyTitle(id.brand)]
        })
    }

    func testOrder() throws {
        let all = ProviderId.allCases.map(\.rawValue)
        let incoming: [[String]] = [[], all.reversed(), ["grok", "claude", "nope", "grok", "codex"], ["udio"], ["perplexity", "claude"]]
        try write("order", incoming.map { order in
            ["incoming": order, "current": all, "applied": ProviderOrderSync.applyIncomingOrder(order, to: all),
             "effective": ProviderOrderSync.effectiveOrder(stored: order.compactMap(ProviderId.init(rawValue:))).map(\.rawValue)]
        })
    }

    // MARK: Pace and reset text

    func testResetText() throws {
        let zones = ["UTC", "America/Denver", "Asia/Kolkata", "Pacific/Auckland"]
        // The second moment is the evening before US clocks go forward.
        let moments = [Self.now, Date(timeIntervalSince1970: 1_804_906_800)]
        let offsets: [Double] = [-60, 0, 1, 59, 60, 3_599, 3_600, 11_520, 86_399, 86_400, 100_000, 172_800, 259_200, 518_399, 518_400, 1_728_000, 8_000_000]
        var cases: [[String: Any]] = []
        for zone in zones {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(identifier: zone)!
            let locale = Locale(identifier: "en_US")
            for now in moments {
                for offset in offsets {
                    let resets = now.addingTimeInterval(offset)
                    let plain = WindowUsage(label: "5-Hour Window", utilization: 42, resetsAt: resets, windowDuration: 604_800)
                    let both = WindowUsage(label: "Credits", utilization: 42, resetsAt: resets, windowDuration: 604_800,
                                           sublabelOverride: "3 / 1,500 used", showsResetWithOverride: true)
                    let widget = WidgetDataStore.WidgetSnapshot.WindowEntry(
                        label: "5-Hour", utilization: 42, resetsAt: resets, windowDuration: 604_800)
                    cases.append(["now": date(now), "timeZone": zone, "resetsAt": date(resets), "windowDuration": 604_800,
                                  "text": plain.timeUntilReset(now: now, calendar: calendar, locale: locale),
                                  "textWithOverride": both.timeUntilReset(now: now, calendar: calendar, locale: locale),
                                  "widgetText": widget.shortTimeUntilReset(now: now, calendar: calendar, locale: locale),
                                  "pace": plain.pace(now: now)])
                }
            }
        }
        try write("reset-text", cases)
    }

    func testClearedResets() throws {
        let readings: [(String, Double, Double?)] = [("future", 60, nil), ("passed", -60, nil), ("exactly now", 0, nil),
                                                     ("passed, read before", -60, -120), ("passed, read after", -60, -30), ("read at the reset", -60, -60)]
        try write("cleared-resets", readings.map { name, offset, read in
            let w = WindowUsage(label: "Weekly", utilization: 80, resetsAt: Self.now.addingTimeInterval(offset), windowDuration: 604_800)
            let readAt = read.map { Self.now.addingTimeInterval($0) }
            return ["name": name, "now": date(Self.now), "readAt": orNull(readAt.map(date)), "window": dump(w),
                    "cleared": orNull(w.clearedIfReset(now: Self.now, readAt: readAt).map(dump))]
        })
    }

    // MARK: Provider responses

    private func claude(_ json: String) throws -> ProviderUsageSnapshot {
        try ClaudeProvider.mapToSnapshot(UsageService.makeDecoder().decode(UsageData.self, from: Data(json.utf8)))
    }

    private func export(_ name: String, _ inputs: [(String, String)], _ map: (String) throws -> ProviderUsageSnapshot) throws {
        try write(name, inputs.map { title, json in
            var result: [String: Any] = ["name": title, "now": date(Self.now), "timeZone": "UTC", "input": json]
            do { result["expected"] = dump(try map(json)) } catch { result["fails"] = true }
            return result
        })
    }

    func testClaude() throws {
        let five = #""five_hour":{"utilization":12.5,"resets_at":"2026-12-31T11:49:59.631262+00:00"}"#
        let seven = #""seven_day":{"utilization":4,"resets_at":"2027-01-05T06:00:00+00:00"}"#
        try export("claude", [
            ("free", "{\(five),\(seven)}"),
            ("pro", "{\(five),\(seven),\"seven_day_opus\":{\"utilization\":1,\"resets_at\":null}}"),
            ("max with extra usage", "{\(five),\(seven),\"extra_usage\":{\"is_enabled\":true,\"monthly_limit\":4000,\"used_credits\":215.4,\"utilization\":5.4}}"),
            ("idle", #"{"five_hour":{"utilization":0,"resets_at":null},"seven_day":{"utilization":null,"resets_at":null}}"#),
            ("no session limit", "{\"five_hour\":null,\(seven),\"extra_usage\":{\"is_enabled\":false}}"),
            ("limits only", #"{"limits":[{"kind":"session","percent":9,"resets_at":"2026-12-31T10:00:00Z"},{"kind":"weekly_all","percent":33,"resets_at":"2027-01-02T00:00:00Z"}]}"#),
            ("model limits", "{\(five),\(seven),\"limits\":[{\"kind\":\"weekly_scoped\",\"percent\":7,\"resets_at\":\"2027-01-05T06:00:00+00:00\",\"scope\":{\"model\":{\"id\":null,\"display_name\":\"Fable\"},\"surface\":null}},{\"kind\":\"weekly_scoped\",\"percent\":null,\"resets_at\":null,\"scope\":{\"model\":{\"display_name\":\"Opus\"}}},{\"kind\":\"weekly_scoped\",\"percent\":3,\"scope\":null}]}"),
            ("nothing", "{}"),
        ], claude)
    }

    func testCodex() throws {
        try export("codex", [
            ("plus", #"{"primary":{"used_percent":42.0,"window_minutes":300,"resets_at":1798715000},"secondary":{"used_percent":12.0,"window_minutes":10080,"resets_at":1799200000},"plan_type":"plus"}"#),
            ("weekly in the first slot", #"{"primary":{"used_percent":8.0,"window_minutes":10080,"resets_at":1799200000},"secondary":{"used_percent":60.0,"window_minutes":299,"resets_at":1798715000},"plan_type":"pro"}"#),
            ("weekly only", #"{"primary":{"used_percent":8.0,"window_minutes":10079,"resets_at":1799200000},"secondary":null,"plan_type":"pro"}"#),
            ("weeks old", #"{"primary":{"used_percent":86.0,"window_minutes":43200,"resets_at":1789956079},"plan_type":"free"}"#),
            ("odd windows", #"{"primary":{"used_percent":5.0,"window_minutes":120,"resets_at":1798715000},"secondary":{"used_percent":6.0,"window_minutes":4320,"resets_at":1798900000}}"#),
            ("credits", #"{"credits":{"has_credits":true,"unlimited":false,"balance":"12.50"}}"#),
            ("unlimited", #"{"credits":{"has_credits":true,"unlimited":true,"balance":null}}"#),
            ("empty", "{}"),
        ]) { CodexProvider.mapToSnapshot(try JSONDecoder().decode(CodexRateLimits.self, from: Data($0.utf8)), now: Self.now) }
    }

    func testCopilot() throws {
        func paid(_ plan: String, _ quota: String, _ more: String = "") -> String {
            "{\"copilot_plan\":\"\(plan)\",\"quota_reset_date\":\"2027-01-31\"\(more),\"quota_snapshots\":{\"premium_interactions\":{\(quota)}}}"
        }
        try export("copilot", [
            ("free", #"{"access_type_sku":"free_limited_copilot","copilot_plan":"free","limited_user_quotas":{"chat":30,"completions":1500},"monthly_quotas":{"chat":50,"completions":2000},"limited_user_reset_date":"2027-01-15"}"#),
            ("pro", paid("individual", #""entitlement":300,"remaining":225,"percent_remaining":75.0,"unlimited":false"#)),
            ("over the limit", paid("business", #""entitlement":300,"remaining":-30,"percent_remaining":0.0,"unlimited":false"#)),
            ("credits, text numbers", paid("business", #""entitlement":"1500","remaining":"1497","percent_remaining":99.8,"unlimited":false"#, #","token_based_billing":true"#)),
            ("unlimited", paid("enterprise", #""entitlement":0,"remaining":0,"percent_remaining":100.0,"unlimited":true"#)),
            ("unlimited credits", paid("enterprise", #""entitlement":0,"remaining":0,"percent_remaining":100.0,"unlimited":true,"credits_used":12345"#, #","token_based_billing":true"#)),
            ("no quota for this seat", #"{"copilot_plan":"business"}"#),
            ("empty", "{}"),
        ]) { CopilotProvider.mapToSnapshot(try JSONDecoder().decode(CopilotUserInfo.self, from: Data($0.utf8))) }
    }

    func testCursorSummary() throws {
        func summary(_ plan: String, _ type: String = "pro") -> String {
            "{\"billingCycleEnd\":\"2027-01-20T00:00:00.000Z\",\"billingCycleStart\":\"2026-12-20T00:00:00.000Z\",\"membershipType\":\"\(type)\",\"individualUsage\":{\"plan\":{\(plan)}}}"
        }
        try export("cursor", [
            ("requests", summary(#""enabled":true,"used":100,"limit":500,"totalPercentUsed":20"#)),
            ("no server percent", summary(#""enabled":true,"used":125,"limit":500"#)),
            ("no limit", summary(#""enabled":true,"used":3,"limit":0"#, "free")),
            ("no dates", #"{"membershipType":"free_trial","individualUsage":{"plan":{"enabled":true,"used":1,"limit":50}}}"#),
        ]) { CursorProvider.mapToSnapshot(try JSONDecoder().decode(CursorUsageSummary.self, from: Data($0.utf8))) }
    }

    func testCursorUnified() throws {
        let usage = "{\"billingCycleEnd\":\"1799020800000\",\"planUsage\":{\"totalPercentUsed\":%@}}"
        let plan = "{\"isMerged\":true,\"planInfo\":{\"includedUsageResetsAt\":%@}}"
        let inputs: [(name: String, type: String, usage: String, plan: String?)] = [
            ("weekly reset as text", "unified_ultra", String(format: usage, "12.25"), String(format: plan, "\"1798934400123\"")),
            ("weekly reset as number", "unified_pro", String(format: usage, "64.35"), String(format: plan, "1798934400000")),
            ("no plan answer", "unified_team_x", String(format: usage, "1200"), nil),
            ("no usage", "unified_free", "{}", "{}"),
            ("below zero", "UNIFIED_pro", String(format: usage, "-3"), "{\"planInfo\":{}}"),
        ]
        try write("cursor-unified", inputs.map { c in
            let summary = "{\"membershipType\":\"\(c.type)\"}"
            let decoder = JSONDecoder()
            let snapshot = CursorProvider.mapUnifiedSnapshot(
                summary: try decoder.decode(CursorUsageSummary.self, from: Data(summary.utf8)),
                usage: try decoder.decode(CursorCurrentPeriodUsage.self, from: Data(c.usage.utf8)),
                plan: try c.plan.map { try decoder.decode(CursorPlanInfoResponse.self, from: Data($0.utf8)) }
            )
            return ["name": c.name, "summary": summary, "usage": c.usage, "plan": orNull(c.plan), "expected": dump(snapshot)]
        })
    }

    func testElevenLabs() throws {
        let inputs = [
            ("typical", #"{"tier":"creator","character_count":95123,"character_limit":100000,"next_character_count_reset_unix":1799712000}"#),
            ("no reset or tier", #"{"tier":null,"character_count":0,"character_limit":10000}"#),
            ("no limit", #"{"tier":"free","character_count":12,"character_limit":0}"#),
            ("far over, whole numbers with a decimal point", #"{"tier":"growing_business","character_count":1234567.0,"character_limit":100}"#),
        ]
        try write("elevenlabs", inputs.map { name, json in
            let sub = try JSONDecoder().decode(ElevenLabsSubscription.self, from: Data(json.utf8))
            return ["name": name, "input": json, "expected": dump(ElevenLabsProvider.mapToSnapshot(sub))]
        })
    }

    /// Whole session files through the real reader, including days when the clocks change.
    func testGeminiCLI() async throws {
        func message(_ at: String, _ tokens: String = "{\"total\":20481}", type: String = "gemini") -> String {
            "{\"type\":\"\(type)\",\"timestamp\":\"\(at)\",\"tokens\":\(tokens)}"
        }
        func file(_ messages: String...) -> String { "{\"messages\":[\(messages.joined(separator: ","))]}" }
        let today = "2026-12-31T08:30:00.528Z"
        let inputs: [(name: String, plan: GeminiPlan, now: Double, files: [String])] = [
            ("nothing yet", .free, 1_798_707_600, []),
            ("either side of Pacific midnight", .standard, 1_798_707_600,
             [file(message("2026-12-31T07:59:59.999Z"), message("2026-12-31T08:00:00Z"), message(today))]),
            ("two files, only Gemini's replies", .enterprise, 1_798_707_600,
             [file(message(today), message(today, type: "user")), file(message(today, "{\"total\":1500000}"))]),
            ("bad messages drop only themselves", .standard, 1_798_707_600,
             [file("{\"type\":\"gemini\"}", "7", message("yesterday"), message(today, "{\"total\":\"x\"}"), message(today, "null"), message(today, "{\"total\":999}")),
              "not json", "{}"]),
            ("over the budget", .free, 1_798_707_600, [file(message(today, "{\"total\":2500000}"))]),
            ("clocks go back", .standard, 1_793_550_000, [file(message("2026-11-01T07:30:00Z"))]),
            ("clocks go forward", .standard, 1_805_054_400, [file(message("2027-03-14T08:30:00Z"))]),
        ]
        var cases: [[String: Any]] = []
        for c in inputs {
            let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: home) }
            let chats = home.appendingPathComponent(".gemini/tmp/p/chats")
            try FileManager.default.createDirectory(at: chats, withIntermediateDirectories: true)
            let now = Date(timeIntervalSince1970: c.now)
            for (i, text) in c.files.enumerated() {
                let url = chats.appendingPathComponent("session-\(i).json")
                try Data(text.utf8).write(to: url)
                try FileManager.default.setAttributes([.modificationDate: now], ofItemAtPath: url.path)
            }
            let provider = GeminiProvider(home: home, fixedCLIPath: { nil }, findInLoginShell: { _ in nil })
            let snapshot = await provider.fetchUsage(plan: c.plan, now: now)
            cases.append(["name": c.name, "plan": c.plan.rawValue, "now": c.now, "files": c.files, "expected": dump(snapshot)])
        }
        try write("gemini-cli", cases)
    }

    func testGrokBot() throws {
        try export("grok-bot", [
            ("used up", #"{"currentPeriodStart":"2026-12-28T16:10:15.372Z","nextResetTimestampUtc":"2027-01-04T16:10:15.372Z","grokPlanLabel":"Grok Bot Plan","cursorPlanName":"Free","includedLimitZero":true}"#),
            ("some left", #"{"usagePercent":42,"hasAvailableUsage":true,"currentPeriodStart":"2026-12-28T16:10:15Z","nextResetTimestampUtc":"2027-01-04T16:10:15Z","grokPlanLabel":"SuperGrok"}"#),
            ("no period", #"{"hasAvailableUsage":true}"#),
        ]) { GrokBotProvider.mapToSnapshot(try JSONDecoder().decode(SandUsageStatus.self, from: Data($0.utf8))) }
    }

    // MARK: Prepaid balances

    func testBalances() throws {
        // (day offset from now, balance); the last one is today's reading.
        let stories: [(String, [(Double, Double)])] = [
            ("first reading", [(0, 1000)]), ("steady use", [(-6, 1000), (-4, 900), (-2, 780.5), (0, 700)]),
            ("topped up", [(-5, 300), (-3, 100), (-1, 2100), (0, 2000)]), ("unused", [(-3, 50), (0, 50)]),
            ("old history", [(-40, 5000), (-20, 4000), (-1, 3000), (0, 2990)]), ("empty", [(-2, 10), (0, 0)]),
        ]
        try write("balances", stories.map { name, readings in
            var history = BalanceHistory()
            for (day, balance) in readings {
                RunwayProvider.recordBalance(balance, in: &history, now: Self.now.addingTimeInterval(day * 86_400))
            }
            let last = readings.last!.1
            return ["name": name, "now": date(Self.now), "timeZone": "UTC",
                    "readings": readings.map { ["at": date(Self.now.addingTimeInterval($0.0 * 86_400)), "balance": $0.1] as [String: Any] },
                    "averageDaily": history.averageDailyUsage(days: 7, now: Self.now),
                    "runway": dump(RunwayProvider.mapToSnapshot(currentBalance: last, history: history, now: Self.now)),
                    "stability": dump(StableDiffusionProvider.mapToSnapshot(currentBalance: last, history: history, now: Self.now))]
        })
    }

    // MARK: Browser readings

    func testWebPools() throws {
        let pools: [ProviderId] = [.chatgpt, .geminiConsumer, .midjourney, .leonardo, .suno, .udio, .grok, .perplexity, .elevenlabs]
        let ages: [Double] = [0, 14, 16, 24, 26, 29, 31, 180, 47 * 60, 49 * 60] // minutes
        var cases: [[String: Any]] = []
        for id in pools {
            for age in ages {
                for shortResets in [3_600.0, -60] {
                    let snap = BridgeSnapshot(
                        provider: id.rawValue, capturedAt: Self.now.addingTimeInterval(-age * 60), estimated: id == .chatgpt ? true : nil,
                        shortWindow: BridgeWindow(label: "Session", utilization: 0.425, resetsAt: Self.now.addingTimeInterval(shortResets),
                                                  windowDurationSec: 18_000, sublabelOverride: nil),
                        longWindow: BridgeWindow(label: "Weekly", utilization: 12, resetsAt: Self.now.addingTimeInterval(-30),
                                                 windowDurationSec: 604_800, sublabelOverride: "x"),
                        planLabel: id == .suno ? "" : "Plus")
                    cases.append(["provider": id.rawValue, "now": date(Self.now), "capturedAt": date(snap.capturedAt),
                                  "shortResetsAt": date(snap.shortWindow.resetsAt), "longResetsAt": date(snap.longWindow!.resetsAt),
                                  "live": WebPoolFreshness.isLive(snap, id: id, now: Self.now),
                                  "usable": WebPoolFreshness.isUsable(snap, id: id, now: Self.now),
                                  "planLabel": WebCompanionProvider.planLabel(of: snap),
                                  "expected": dump(WebCompanionProvider.map(snap, id: id, now: Self.now))])
                }
            }
        }
        try write("web-pools", cases)
    }
}
