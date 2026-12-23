import Foundation
import os

/// Grok Bot's weekly pool, read with Cursor's sign-in.
///
/// Grok Bot (grok.com/bot) is billed through Cursor ("Sand"), not grok.com: no
/// grok.com counter moves when it's used. Cursor's dashboard service reports the
/// pool to the same Cursor IDE token `CursorProvider` already reads, so this needs
/// Cursor installed and signed in to the account Grok Bot is linked to.
///
/// API: `POST https://api2.cursor.sh/aiserver.v1.DashboardService/GetSandUsageStatus`,
/// Connect-protocol JSON, empty body. Live 2026-12-23 (free account, out of usage):
/// `currentPeriodStart` / `nextResetTimestampUtc` = the Bot's own 7-day window (matched
/// Grok Bot's "Resets Wed, Dec 30 at 9:10 AM"), `grokPlanLabel`, `cursorPlanName`, no
/// `usagePercent` and no `hasAvailableUsage`. Proto3 JSON leaves out zero/false
/// fields, so a missing `hasAvailableUsage` means none is left.
actor GrokBotProvider: UsageProvider {
    let id = ProviderId.grokBot
    let pollInterval: TimeInterval = 300

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "GrokBotProvider")
    static let noPlanReason = "No Grok Bot plan on this Cursor account"
    private static let url = URL(string: "https://api2.cursor.sh/aiserver.v1.DashboardService/GetSandUsageStatus")!

    func checkConnection() async -> ProviderConnectionState {
        if let forced = DetectionScenario.current.forcedConnection { return forced }
        guard CursorProvider.isCursorInstalled() else { return .notInstalled }
        guard let token = await CursorProvider.readAccessToken() else { return .installedNoAuth }
        do {
            return Self.connectionState(for: try await fetchStatus(token: token))
        } catch {
            Self.log.warning("Grok Bot connection check failed: \(error.localizedDescription, privacy: .public)")
            return ConnectionVerdict.state(after: error, cachedPlan: ConnectionVerdict.cachedPlan(for: .grokBot))
        }
    }

    func fetchUsage() async throws -> ProviderUsageSnapshot {
        guard let token = await CursorProvider.readAccessToken() else { throw AppError.notAuthenticated }
        return Self.mapToSnapshot(try await fetchStatus(token: token))
    }

    private func fetchStatus(token: String) async throws -> SandUsageStatus {
        var request = URLRequest(url: Self.url)
        request.httpMethod = "POST"
        request.timeoutInterval = 10
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "Connect-Protocol-Version")
        request.httpBody = Data("{}".utf8)

        let (data, response) = try await URLSession.shared.data(for: request)
        if let http = response as? HTTPURLResponse {
            switch http.statusCode {
            case 200...299: break
            case 401, 403: throw AppError.tokenExpired
            case 429:
                let retryAfter = http.value(forHTTPHeaderField: "Retry-After").flatMap { TimeInterval($0) }
                throw AppError.rateLimited(retryAfter: retryAfter)
            default: throw AppError.httpError(statusCode: http.statusCode)
            }
        }
        do {
            return try JSONDecoder().decode(SandUsageStatus.self, from: data)
        } catch {
            throw AppError.decodingFailed(underlying: error)
        }
    }

    // MARK: - Mapping

    /// Signed in to Cursor; what the pool's answer means. No period at all: this account
    /// has no Grok Bot plan. That's not a sign-in problem, so don't ask for one.
    nonisolated static func connectionState(for status: SandUsageStatus) -> ProviderConnectionState {
        guard status.nextResetTimestampUtc != nil else { return .unavailable(reason: noPlanReason) }
        return .connected(plan: planLabel(status))
    }

    /// "Grok Bot Plan" is the generic name every account gets; Cursor's plan says more.
    nonisolated static func planLabel(_ status: SandUsageStatus) -> String {
        if let grok = status.grokPlanLabel, !grok.isEmpty, grok != "Grok Bot Plan" { return grok }
        return status.cursorPlanName ?? status.grokPlanLabel ?? ""
    }

    nonisolated static func mapToSnapshot(_ status: SandUsageStatus) -> ProviderUsageSnapshot {
        let start = status.currentPeriodStart.flatMap(parseDate)
        let reset = status.nextResetTimestampUtc.flatMap(parseDate)
        // None left reads as full, whatever the percent says (it's absent on free accounts).
        let percent = status.hasAvailableUsage == true ? max(0, status.usagePercent ?? 0) : 100
        return ProviderUsageSnapshot(
            shortWindow: WindowUsage(
                label: "Weekly",
                utilization: min(percent, 999),
                resetsAt: reset ?? .distantFuture,
                windowDuration: CursorProvider.cycleDuration(start: start, end: reset)
            ),
            longWindow: nil,
            planLabel: planLabel(status),
            extraUsage: nil,
            creditsBalance: nil
        )
    }

    private nonisolated static func parseDate(_ text: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
}

/// `GetSandUsageStatus` response: only the fields Tokenomics uses. Every field is
/// optional because proto3 JSON leaves out zero and false values.
struct SandUsageStatus: Decodable, Sendable {
    let usagePercent: Double?
    let hasAvailableUsage: Bool?
    let currentPeriodStart: String?
    let nextResetTimestampUtc: String?
    let grokPlanLabel: String?
    let cursorPlanName: String?
}
