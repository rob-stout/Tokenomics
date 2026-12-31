import Foundation
import os

/// Gemini CLI usage provider — counts requests from local session files against plan limits
actor GeminiProvider: UsageProvider {
    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "GeminiProvider")
    let id = ProviderId.gemini
    let pollInterval: TimeInterval = 60 // 1 min — local files, no rate limit

    private let authFile: URL
    private let tmpDir: URL
    private let cliLocator: CLILocator

    /// - Parameters:
    ///   - home: Folder holding `.gemini`. Injected so tests use a temp folder.
    ///   - fixedCLIPath: Same fixed locations `GeminiConnector` checks.
    ///   - findInLoginShell: Same login-shell search the connector uses after
    ///     "Already have Gemini CLI?", so a copy it found (e.g. under nvm) counts here too.
    init(
        home: URL = FileManager.default.homeDirectoryForCurrentUser,
        fixedCLIPath: @escaping @Sendable () -> URL? = { ConnectorSystem.live.cliPath("gemini") },
        findInLoginShell: @escaping @Sendable (String) async -> URL? = { await LoginShell.find($0) }
    ) {
        self.authFile = home.appendingPathComponent(".gemini/oauth_creds.json")
        self.tmpDir = home.appendingPathComponent(".gemini/tmp")
        // A Gemini sign-in on disk is the evidence worth a login-shell search for.
        self.cliLocator = CLILocator(
            commandName: "gemini",
            evidenceFile: authFile,
            fixedPath: fixedCLIPath,
            findInLoginShell: findInLoginShell
        )
    }

    func checkConnection() async -> ProviderConnectionState {
        if let forced = DetectionScenario.current.forcedConnection { return forced }
        guard await cliLocator.locate() != nil else {
            return .notInstalled
        }

        guard FileManager.default.fileExists(atPath: authFile.path) else {
            return .installedNoAuth
        }

        guard let data = try? Data(contentsOf: authFile),
              !data.isEmpty else {
            return .installedNoAuth
        }

        let plan = SettingsService.geminiPlan ?? .free
        // Google stopped serving personal logins in Gemini CLI on 2026-06-18. A Google
        // sign-in with no Code Assist plan chosen here is almost certainly one of those:
        // say so instead of drawing 0% bars against daily limits that no longer exist.
        // (Code Assist Standard/Enterprise also sign in with Google, so a chosen paid plan wins.)
        if plan == .free, Self.isPersonalGoogleLogin(settingsFile: authFile.deletingLastPathComponent().appendingPathComponent("settings.json")) {
            return .unavailable(reason: "Personal Google accounts no longer work with Gemini CLI")
        }
        return .connected(plan: plan.displayLabel)
    }

    /// True when ~/.gemini/settings.json says the CLI signs in with a personal Google account.
    nonisolated static func isPersonalGoogleLogin(settingsFile: URL) -> Bool {
        guard let data = try? Data(contentsOf: settingsFile),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        let security = json["security"] as? [String: Any]
        let auth = security?["auth"] as? [String: Any]
        // Older CLI versions kept it at the top level.
        let selected = (auth?["selectedType"] as? String) ?? (json["selectedAuthType"] as? String)
        return selected == "oauth-personal"
    }

    func fetchUsage() async throws -> ProviderUsageSnapshot {
        fetchUsage(plan: SettingsService.geminiPlan ?? .free, now: Date())
    }

    func fetchUsage(plan: GeminiPlan, now: Date) -> ProviderUsageSnapshot {
        let midnightPT = Self.midnightPacific(for: now)
        let messages = collectGeminiMessages(modifiedSince: midnightPT)

        var dailyCount = 0
        var dailyTokens = 0

        for message in messages {
            if message.timestamp >= midnightPT {
                dailyCount += 1
                dailyTokens += message.totalTokens
            }
        }

        let requestUtilization = Double(dailyCount) / Double(plan.dailyLimit) * 100
        let tokenUtilization = Double(dailyTokens) / Double(plan.dailyTokenBudget) * 100

        let nextMidnightPT = Self.nextMidnightPacific(after: midnightPT)

        let requestSublabel = "\(dailyCount) of \(plan.dailyLimit.formatted()) requests today"
        let tokenSublabel = "\(Self.formatTokens(dailyTokens)) of \(Self.formatTokens(plan.dailyTokenBudget)) tokens today"

        return ProviderUsageSnapshot(
            shortWindow: WindowUsage(
                label: "Tokens Today",
                utilization: min(tokenUtilization, 100),
                resetsAt: nextMidnightPT,
                windowDuration: 86400,
                sublabelOverride: tokenSublabel
            ),
            longWindow: WindowUsage(
                label: "Requests Today",
                utilization: min(requestUtilization, 100),
                resetsAt: nextMidnightPT,
                windowDuration: 86400,
                sublabelOverride: requestSublabel
            ),
            planLabel: plan.displayLabel,
            extraUsage: nil,
            creditsBalance: nil,
            // Counted from local session files against assumed plan limits — not
            // a figure Google reports.
            estimated: true
        )
    }

    /// Formats token counts for display (e.g. 20,481 → "20.5K")
    private static func formatTokens(_ count: Int) -> String {
        if count >= 1_000_000 {
            return String(format: "%.1fM", Double(count) / 1_000_000)
        } else if count >= 1_000 {
            return String(format: "%.1fK", Double(count) / 1_000)
        }
        return "\(count)"
    }

    // MARK: - Date Parsing

    /// Gemini timestamps include milliseconds (e.g. "2026-03-03T16:02:55.528Z")
    /// which the default .iso8601 strategy doesn't handle
    private static let geminiDateStrategy: JSONDecoder.DateDecodingStrategy = .custom { decoder in
        let container = try decoder.singleValueContainer()
        let string = try container.decode(String.self)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: string) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        if let date = formatter.date(from: string) { return date }
        throw DecodingError.dataCorruptedError(in: container, debugDescription: "Invalid date: \(string)")
    }

    // MARK: - Session File Parsing

    /// Collects all `type: "gemini"` messages from session files written since `cutoff`.
    /// Older files can't hold a message from today, so they aren't read at all: history
    /// grows without limit and every file was being fully decoded every minute.
    private func collectGeminiMessages(modifiedSince cutoff: Date) -> [GeminiMessage] {
        let fm = FileManager.default
        guard fm.fileExists(atPath: tmpDir.path) else { return [] }

        var results: [GeminiMessage] = []
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = Self.geminiDateStrategy

        // Walk ~/.gemini/tmp/*/chats/session-*.json
        let projectDirs: [String]
        do {
            projectDirs = try fm.contentsOfDirectory(atPath: tmpDir.path)
        } catch {
            Self.log.error("Failed to list Gemini tmp dir: \(error.localizedDescription)")
            return []
        }

        for project in projectDirs {
            let chatsDir = tmpDir.appendingPathComponent(project).appendingPathComponent("chats")
            let sessionFiles: [String]
            do {
                sessionFiles = try fm.contentsOfDirectory(atPath: chatsDir.path)
            } catch {
                Self.log.debug("Skipping \(project): \(error.localizedDescription)")
                continue
            }

            for file in sessionFiles {
                guard file.hasPrefix("session-") && file.hasSuffix(".json") else { continue }

                let filePath = chatsDir.appendingPathComponent(file)
                let modified = (try? filePath.resourceValues(forKeys: [.contentModificationDateKey]))?
                    .contentModificationDate
                if let modified, modified < cutoff { continue }
                do {
                    let data = try Data(contentsOf: filePath)
                    let session = try decoder.decode(GeminiSession.self, from: data)
                    for message in session.messages.compactMap(\.value) where message.type == "gemini" {
                        results.append(message)
                    }
                } catch {
                    Self.log.error("Failed to decode \(file): \(error.localizedDescription)")
                    continue
                }
            }
        }

        return results
    }

    // MARK: - Time Helpers

    /// Returns midnight Pacific Time for the given date
    static func midnightPacific(for date: Date) -> Date {
        pacificCalendar.startOfDay(for: date)
    }

    /// The next Pacific midnight. Adding 86,400 s is an hour off on DST change days
    /// (23:00 on fall-back day, 01:00 on spring-forward day).
    static func nextMidnightPacific(after midnight: Date) -> Date {
        pacificCalendar.date(byAdding: .day, value: 1, to: midnight) ?? midnight.addingTimeInterval(86400)
    }

    private static var pacificCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        if let pacific = TimeZone(identifier: "America/Los_Angeles") { calendar.timeZone = pacific }
        return calendar
    }
}

// MARK: - Gemini Session Models

/// Minimal decode of a Gemini session file — only the fields we need
private struct GeminiSession: Decodable {
    /// One undecodable message (e.g. a missing timestamp) drops only itself, not the file.
    let messages: [Lenient<GeminiMessage>]
}

/// Decodes to nil instead of failing the containing array.
private struct Lenient<Wrapped: Decodable>: Decodable {
    let value: Wrapped?
    init(from decoder: Decoder) throws {
        value = try? Wrapped(from: decoder)
    }
}

private struct GeminiMessage: Decodable {
    let type: String
    let timestamp: Date
    let tokens: GeminiTokens?

    var totalTokens: Int { tokens?.total ?? 0 }
}

private struct GeminiTokens: Decodable {
    let input: Int?
    let output: Int?
    let total: Int?
}
