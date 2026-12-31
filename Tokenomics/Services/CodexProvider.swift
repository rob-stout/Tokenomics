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

    /// The newest reading returned so far. A later poll must never step back to an
    /// older reading: a one-poll dip to a stale number (or to 0%) is what fired false
    /// "ready again" and repeat threshold alerts (audit A2-1).
    private var lastReading: CodexReading?

    /// - Parameter home: Folder holding `.codex`. Injected so tests use a temp folder.
    init(home: URL = FileManager.default.homeDirectoryForCurrentUser) {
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
        // zero-usage state, not an error. mapToSnapshot handles nil limits
        // gracefully — zero utilization, "No active session" sublabel.
        let found = findLatestReading()
        if let reading = found.windowed {
            lastReading = Self.newer(reading, than: lastReading)
        }
        return Self.mapToSnapshot(lastReading?.rateLimits ?? found.windowless)
    }

    // MARK: - JSONL Parsing

    /// One main-limit `rate_limits` event with at least one window.
    struct CodexReading: Sendable {
        let rateLimits: CodexRateLimits
        /// The event's own `timestamp`; nil on lines that don't carry one.
        let timestamp: Date?
        /// The session file's last write, used to order readings without a timestamp.
        let fileModified: Date
    }

    /// What one file's scan found: a windowed main-limit reading, and/or a windowless
    /// main-limit event (still useful for plan_type / credits).
    struct ScanResult: Sendable {
        var windowed: CodexReading?
        var windowless: CodexRateLimits?
    }

    /// How many recent day folders to look in. Folder names are session *start* dates,
    /// so a long-running or resumed session keeps writing into an older folder.
    private static let dayFoldersToScan = 7
    /// Rate limits are account-wide; the freshest is in one of the last few written files.
    private static let filesToCompare = 3

    /// The freshest main-limit reading across recent session files. Files are taken in
    /// order of last write (not by name: a resumed session appends to an older-named
    /// file), and the top few are compared by event time, because a file's mtime also
    /// moves when Codex writes lines that carry no rate limits.
    private func findLatestReading() -> ScanResult {
        var result = ScanResult()
        var compared = 0
        for file in recentSessionFiles() {
            let scan = Self.scanSessionFile(file.url, modified: file.modified)
            if result.windowless == nil { result.windowless = scan.windowless }
            guard let reading = scan.windowed else { continue }
            result.windowed = Self.newer(reading, than: result.windowed)
            compared += 1
            if compared >= Self.filesToCompare { break }
        }
        return result
    }

    /// `.jsonl` files from the most recent day folders, newest write first.
    private func recentSessionFiles() -> [(url: URL, modified: Date)] {
        let fm = FileManager.default
        func subfolders(_ url: URL) -> [URL] {
            ((try? fm.contentsOfDirectory(atPath: url.path)) ?? [])
                .sorted(by: >)
                .map { url.appendingPathComponent($0) }
        }
        var dayFolders: [URL] = []
        outer: for year in subfolders(sessionsDir) {
            for month in subfolders(year) {
                for day in subfolders(month) {
                    dayFolders.append(day)
                    if dayFolders.count >= Self.dayFoldersToScan { break outer }
                }
            }
        }
        let files = dayFolders.flatMap { day in
            ((try? fm.contentsOfDirectory(at: day, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [])
                .filter { $0.pathExtension == "jsonl" }
        }
        return files
            .map { url in
                let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?
                    .contentModificationDate ?? .distantPast
                return (url: url, modified: modified)
            }
            .sorted { $0.modified > $1.modified }
    }

    /// Tail sizes tried in turn. The last rate-limit line can sit behind a large tool
    /// output, so a tail with none is widened before the file is given up on.
    private static let tailSizes: [UInt64] = [16 * 1024, 128 * 1024, 1024 * 1024, 8 * 1024 * 1024]

    /// Scans a session file backwards for the last main-limit rate-limit event,
    /// widening the tail until it finds a windowed one or has read the whole file.
    nonisolated static func scanSessionFile(_ url: URL, modified: Date) -> ScanResult {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return ScanResult() }
        defer { try? handle.close() }
        guard let fileSize = try? handle.seekToEnd(), fileSize > 0 else { return ScanResult() }

        var result = ScanResult()
        for size in tailSizes {
            let readSize = min(fileSize, size)
            guard (try? handle.seek(toOffset: fileSize - readSize)) != nil,
                  let data = try? handle.read(upToCount: Int(readSize)) else { break }
            let scan = scanLines(tailText(data, isWholeFile: readSize == fileSize), file: url, modified: modified)
            if result.windowless == nil { result.windowless = scan.windowless }
            if let windowed = scan.windowed {
                result.windowed = windowed
                break
            }
            if readSize == fileSize { break }
        }
        return result
    }

    /// Decodes a tail leniently. A cut can land mid-line, or even mid-character (Codex
    /// writes non-ASCII text raw), so everything before the first newline is dropped.
    nonisolated static func tailText(_ data: Data, isWholeFile: Bool) -> String {
        var bytes = data[...]
        if !isWholeFile, let newline = bytes.firstIndex(of: UInt8(ascii: "\n")) {
            bytes = bytes[bytes.index(after: newline)...]
        }
        return String(decoding: bytes, as: UTF8.self)
    }

    private nonisolated static func scanLines(_ content: String, file: URL, modified: Date) -> ScanResult {
        let decoder = JSONDecoder()
        var result = ScanResult()
        for line in content.split(whereSeparator: \.isNewline).reversed() {
            guard line.contains("rate_limits") else { continue }
            let event: CodexSessionEvent
            do {
                event = try decoder.decode(CodexSessionEvent.self, from: Data(line.utf8))
            } catch {
                log.error("Failed to decode rate_limits line in \(file.lastPathComponent): \(error.localizedDescription)")
                continue
            }
            // Model-specific limits (e.g. limit_id "codex_bengalfox") sit next to the
            // main one and must not drive the main windows. A windowless event (both
            // null) must not end the backward scan; keep it only for plan_type / credits.
            guard let candidate = event.rateLimits, candidate.isMainLimit else { continue }
            if candidate.hasWindow {
                result.windowed = CodexReading(rateLimits: candidate, timestamp: event.timestamp, fileModified: modified)
                return result
            }
            if result.windowless == nil { result.windowless = candidate }
        }
        return result
    }

    /// The fresher of two readings: by event time when both have one, else by file write.
    nonisolated static func newer(_ candidate: CodexReading, than current: CodexReading?) -> CodexReading {
        guard let current else { return candidate }
        if let a = candidate.timestamp, let b = current.timestamp { return a >= b ? candidate : current }
        return candidate.fileModified >= current.fileModified ? candidate : current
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

    nonisolated static func mapToSnapshot(_ rateLimits: CodexRateLimits?, now: Date = Date()) -> ProviderUsageSnapshot {
        let windows = Self.orderedWindows(rateLimits)

        // Primary bar (drives menu bar % and inner ring): the session window when
        // there is one, otherwise whatever single window the plan reports.
        let shortWindow: WindowUsage
        if let primary = windows.first {
            shortWindow = Self.window(primary, now: now)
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
            longWindow = Self.window(secondary, now: now)
        } else {
            longWindow = nil
        }

        let plan = inferPlan(from: rateLimits)

        return ProviderUsageSnapshot(
            shortWindow: shortWindow,
            longWindow: longWindow,
            planLabel: plan,
            extraUsage: nil,
            creditsBalance: rateLimits?.credits?.balance
        )
    }

    private nonisolated static func inferPlan(from limits: CodexRateLimits?) -> String {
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
    /// Top-level ISO 8601 `timestamp` on each line; nil when absent or unparseable.
    let timestamp: Date?

    private enum CodingKeys: String, CodingKey {
        case payload, timestamp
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
        let raw = try? container.decodeIfPresent(String.self, forKey: .timestamp)
        self.timestamp = raw.flatMap(Self.parseTimestamp)
    }

    private static func parseTimestamp(_ raw: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: raw) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: raw)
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
