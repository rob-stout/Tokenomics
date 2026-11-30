import Foundation
import os

/// Codex CLI usage provider — reads local JSONL session files (no network needed)
actor CodexProvider: UsageProvider {
    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "CodexProvider")
    let id = ProviderId.codex
    let pollInterval: TimeInterval = 60 // 1 min — local files, no rate limit

    private let codexDir: URL
    private let sessionsDir: URL
    private let authFile: URL

    init() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        self.codexDir = home.appendingPathComponent(".codex")
        self.sessionsDir = codexDir.appendingPathComponent("sessions")
        self.authFile = codexDir.appendingPathComponent("auth.json")
    }

    func checkConnection() async -> ProviderConnectionState {
        if let forced = DetectionScenario.current.forcedConnection { return forced }
        let fm = FileManager.default

        // Check if Codex CLI is installed
        guard fm.fileExists(atPath: codexDir.path) || isCodexInPath() else {
            return .notInstalled
        }

        // Check for auth
        guard fm.fileExists(atPath: authFile.path) else {
            return .installedNoAuth
        }

        // Verify auth.json has a token
        guard let authData = try? Data(contentsOf: authFile),
              let auth = try? JSONDecoder().decode(CodexAuth.self, from: authData),
              !auth.accessToken.isEmpty else {
            return .installedNoAuth
        }

        // Try to read usage data to confirm everything works
        if let snapshot = try? await fetchUsage() {
            return .connected(plan: snapshot.planLabel)
        }

        // Auth exists but no session data yet — still connected
        return .connected(plan: "—")
    }

    func fetchUsage() async throws -> ProviderUsageSnapshot {
        // No sessions yet (user signed in but hasn't run codex) is a legitimate
        // zero-usage state, not an error. mapToSnapshot handles all-nil data
        // gracefully — zero utilization, "No active session" sublabel.
        let sessionData = findLatestSessionData()
            ?? SessionData(tokenCount: nil, rateLimits: nil)
        return mapToSnapshot(sessionData)
    }

    // MARK: - JSONL Parsing

    /// Combined data from the most recent session's token_count event
    private struct SessionData {
        let tokenCount: CodexTokenCount?
        let rateLimits: CodexRateLimits?
    }

    /// Finds the most recent token_count and rate_limits entries across session files
    private func findLatestSessionData() -> SessionData? {
        let fm = FileManager.default

        guard fm.fileExists(atPath: sessionsDir.path) else { return nil }

        guard let yearDirs = try? fm.contentsOfDirectory(atPath: sessionsDir.path)
            .sorted(by: >) else { return nil }

        for year in yearDirs {
            let yearPath = sessionsDir.appendingPathComponent(year)
            guard let monthDirs = try? fm.contentsOfDirectory(atPath: yearPath.path)
                .sorted(by: >) else { continue }

            for month in monthDirs {
                let monthPath = yearPath.appendingPathComponent(month)
                guard let dayDirs = try? fm.contentsOfDirectory(atPath: monthPath.path)
                    .sorted(by: >) else { continue }

                for day in dayDirs {
                    let dayPath = monthPath.appendingPathComponent(day)
                    guard let sessionFiles = try? fm.contentsOfDirectory(atPath: dayPath.path)
                        .filter({ $0.hasSuffix(".jsonl") })
                        .sorted(by: >) else { continue }

                    for file in sessionFiles {
                        let filePath = dayPath.appendingPathComponent(file)
                        if let data = parseLastSessionData(from: filePath) {
                            return data
                        }
                    }
                }
            }
        }

        return nil
    }

    /// Reads the tail of a JSONL file and extracts the last token_count and rate_limits.
    /// Only reads the last ~16KB to avoid loading entire large session files.
    private func parseLastSessionData(from url: URL) -> SessionData? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }

        let fileSize = handle.seekToEndOfFile()
        guard fileSize > 0 else { return nil }

        // Read tail — token_count events can be larger than rate_limits
        let readSize = min(fileSize, 16384)
        handle.seek(toFileOffset: fileSize - readSize)
        let tailData = handle.readData(ofLength: Int(readSize))

        guard let content = String(data: tailData, encoding: .utf8) else { return nil }

        let lines = content.components(separatedBy: .newlines).reversed()
        let decoder = JSONDecoder()

        var tokenCount: CodexTokenCount?
        var rateLimits: CodexRateLimits?
        var windowlessFallback: CodexRateLimits?

        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty else { continue }

            // Look for token_count events (contain context window data)
            if tokenCount == nil && trimmed.contains("token_count") {
                if let lineData = trimmed.data(using: .utf8) {
                    do {
                        let event = try decoder.decode(CodexTokenCountEvent.self, from: lineData)
                        tokenCount = event.tokenCount
                    } catch {
                        Self.log.error("Failed to decode token_count line in \(url.lastPathComponent): \(error.localizedDescription)")
                    }
                }
            }

            // Look for rate_limits (still useful for plan_type and reset times)
            if rateLimits == nil && trimmed.contains("rate_limits") {
                if let lineData = trimmed.data(using: .utf8) {
                    do {
                        let event = try decoder.decode(CodexSessionEvent.self, from: lineData)
                        // Model-specific limits (e.g. limit_id "codex_bengalfox") sit next to
                        // the main one and must not drive the main windows.
                        // A windowless event (both null) must not end the backward scan; keep
                        // it only as a fallback for plan_type / credits.
                        if let candidate = event.rateLimits, candidate.isMainLimit {
                            if candidate.hasWindow {
                                rateLimits = candidate
                            } else if windowlessFallback == nil {
                                windowlessFallback = candidate
                            }
                        }
                    } catch {
                        Self.log.error("Failed to decode rate_limits line in \(url.lastPathComponent): \(error.localizedDescription)")
                    }
                }
            }

            // Found both — stop scanning
            if tokenCount != nil && rateLimits != nil { break }
        }

        rateLimits = rateLimits ?? windowlessFallback

        // Need at least one source of data
        guard tokenCount != nil || rateLimits != nil else { return nil }

        return SessionData(tokenCount: tokenCount, rateLimits: rateLimits)
    }

    private func isCodexInPath() -> Bool {
        let commonPaths = [
            "/usr/local/bin/codex",
            "\(NSHomeDirectory())/.local/bin/codex",
            "/opt/homebrew/bin/codex",
            // Also check the Tokenomics per-user npm prefix (~/.tokenomics-cli/bin/)
            // so detection succeeds after GuidedInstallRunner installs the CLI.
            GuidedInstallRunner.npmBinDir.appendingPathComponent("codex").path
        ]
        return commonPaths.contains { FileManager.default.fileExists(atPath: $0) }
    }

    /// Pro plans have no 5-hour window, so the primary window can be weekly.
    /// Name the window from its real length instead of assuming 5 hours.
    nonisolated static func windowLabel(minutes: Int) -> String {
        func near(_ target: Int) -> Bool {
            abs(Double(minutes - target)) <= Double(target) * 0.05
        }
        if near(300) { return "5-Hour Window" }
        if near(10_080) { return "Weekly" }
        if near(43_200) { return "Monthly" }
        if minutes >= 1_440 {
            let days = Int((Double(minutes) / 1_440).rounded())
            return "\(days)-Day Window"
        }
        let hours = max(1, Int((Double(minutes) / 60).rounded()))
        return "\(hours)-Hour Window"
    }

    /// Windows ordered session-first, classified by `window_minutes` (< 1 day = session)
    /// rather than by slot: Pro plans can send the weekly window as `primary` with
    /// `secondary` null.
    nonisolated static func orderedWindows(_ limits: CodexRateLimits?) -> [CodexRateLimitWindow] {
        let windows = [limits?.primary, limits?.secondary].compactMap { $0 }
        guard let sessionIndex = windows.firstIndex(where: { $0.windowMinutes < 1440 }) else { return windows }
        return [windows[sessionIndex]] + windows.enumerated().filter { $0.offset != sessionIndex }.map(\.element)
    }

    /// One bar from a session-file window. Codex only writes these during a session, so
    /// the last file can be weeks old: once its reset has passed, that window has started
    /// over and the old percentage is wrong. Show it empty instead of, say, a stuck 86%.
    nonisolated static func window(_ w: CodexRateLimitWindow, now: Date) -> WindowUsage {
        let resetsAt = Date(timeIntervalSince1970: w.resetsAt)
        let expired = resetsAt <= now
        return WindowUsage(
            label: windowLabel(minutes: w.windowMinutes),
            utilization: expired ? 0 : w.usedPercent,
            resetsAt: expired ? .distantFuture : resetsAt,
            windowDuration: Double(w.windowMinutes) * 60,
            sublabelOverride: expired ? "No recent Codex session" : nil
        )
    }

    private func mapToSnapshot(_ data: SessionData) -> ProviderUsageSnapshot {
        let windows = Self.orderedWindows(data.rateLimits)

        // Primary bar (drives menu bar % and inner ring): the session window when
        // there is one, otherwise whatever single window the plan reports.
        let shortWindow: WindowUsage
        if let primary = windows.first {
            shortWindow = Self.window(primary, now: Date())
        } else {
            // No session data yet — .distantFuture is only a pace sentinel; without
            // an override timeUntilReset would format it as a real calendar date.
            shortWindow = WindowUsage(
                label: "5-Hour Window",
                utilization: 0,
                resetsAt: Date.distantFuture,
                windowDuration: 300 * 60,
                sublabelOverride: "No active session"
            )
        }

        // Secondary bar: the remaining (weekly) window, so every coding tool tells a
        // consistent "5-hour + weekly" story.
        let longWindow: WindowUsage?
        if windows.count > 1 {
            let secondary = windows[1]
            longWindow = Self.window(secondary, now: Date())
        } else {
            longWindow = nil
        }

        let plan = inferPlan(from: data.rateLimits)

        return ProviderUsageSnapshot(
            shortWindow: shortWindow,
            longWindow: longWindow,
            planLabel: plan,
            extraUsage: nil,
            creditsBalance: data.rateLimits?.credits?.balance
        )
    }

    private func inferPlan(from limits: CodexRateLimits?) -> String {
        guard let limits else { return "Free" }
        // Prefer explicit plan_type (newer Codex versions)
        if let planType = limits.planType, !planType.isEmpty {
            return planType.prefix(1).uppercased() + planType.dropFirst()
        }
        // Fall back to credits-based inference
        guard let credits = limits.credits else { return "Free" }
        if credits.unlimited { return "Pro" }
        if credits.hasCredits { return "Plus" }
        return "Free"
    }
}

// MARK: - Codex Data Models

private enum CodexError: Error {
    case noSessionData
}

/// Codex auth.json nests the token: `{ "tokens": { "access_token": "..." } }`
private struct CodexAuth: Decodable {
    let accessToken: String

    private enum RootKeys: String, CodingKey {
        case tokens
    }

    private enum TokenKeys: String, CodingKey {
        case accessToken = "access_token"
    }

    init(from decoder: Decoder) throws {
        let root = try decoder.container(keyedBy: RootKeys.self)
        let tokens = try root.nestedContainer(keyedBy: TokenKeys.self, forKey: .tokens)
        self.accessToken = try tokens.decode(String.self, forKey: .accessToken)
    }
}

/// Decodes a token_count event from JSONL:
/// `{ "type": "event_msg", "payload": { "type": "token_count", "info": { ... } } }`
private struct CodexTokenCountEvent: Decodable {
    let tokenCount: CodexTokenCount?

    private enum CodingKeys: String, CodingKey {
        case payload
    }

    private enum PayloadKeys: String, CodingKey {
        case type, info
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        if let payload = try? container.nestedContainer(keyedBy: PayloadKeys.self, forKey: .payload) {
            let type = try? payload.decode(String.self, forKey: .type)
            if type == "token_count" {
                self.tokenCount = try? payload.decode(CodexTokenCount.self, forKey: .info)
            } else {
                self.tokenCount = nil
            }
        } else {
            self.tokenCount = nil
        }
    }
}

/// Token usage from a token_count event's `info` field
struct CodexTokenCount: Decodable, Sendable {
    let lastInputTokens: Int
    let modelContextWindow: Int

    private enum CodingKeys: String, CodingKey {
        case lastTokenUsage = "last_token_usage"
        case modelContextWindow = "model_context_window"
    }

    private enum UsageKeys: String, CodingKey {
        case inputTokens = "input_tokens"
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.modelContextWindow = try container.decode(Int.self, forKey: .modelContextWindow)
        let usage = try container.nestedContainer(keyedBy: UsageKeys.self, forKey: .lastTokenUsage)
        self.lastInputTokens = try usage.decode(Int.self, forKey: .inputTokens)
    }
}

/// A single line in a Codex session JSONL file.
/// Rate limits are nested: `{ "type": "event_msg", "payload": { "rate_limits": { ... } } }`
private struct CodexSessionEvent: Decodable {
    let rateLimits: CodexRateLimits?

    private enum CodingKeys: String, CodingKey {
        case payload
    }

    private enum PayloadKeys: String, CodingKey {
        case rateLimits = "rate_limits"
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        if let payload = try? container.nestedContainer(keyedBy: PayloadKeys.self, forKey: .payload) {
            self.rateLimits = try? payload.decode(CodexRateLimits.self, forKey: .rateLimits)
        } else {
            self.rateLimits = nil
        }
    }
}

struct CodexRateLimits: Decodable, Sendable {
    let primary: CodexRateLimitWindow?
    let secondary: CodexRateLimitWindow?
    let credits: CodexCredits?
    let planType: String?
    /// "codex" for the main limit; model-specific limits carry their own id.
    var limitId: String?

    /// Nil/absent id (older Codex versions) counts as the main limit.
    var isMainLimit: Bool { limitId == nil || limitId == "codex" }

    var hasWindow: Bool { primary != nil || secondary != nil }

    enum CodingKeys: String, CodingKey {
        case primary, secondary, credits
        case planType = "plan_type"
        case limitId = "limit_id"
    }
}

struct CodexRateLimitWindow: Decodable, Sendable {
    let usedPercent: Double
    let windowMinutes: Int
    let resetsAt: Double

    enum CodingKeys: String, CodingKey {
        case usedPercent = "used_percent"
        case windowMinutes = "window_minutes"
        case resetsAt = "resets_at"
    }
}

struct CodexCredits: Decodable, Sendable {
    let hasCredits: Bool
    let unlimited: Bool
    let balance: String?

    enum CodingKeys: String, CodingKey {
        case hasCredits = "has_credits"
        case unlimited
        case balance
    }
}
