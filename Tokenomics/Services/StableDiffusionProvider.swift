import CryptoKit
import Foundation
import os

/// Stability AI usage provider — tracks prepaid credit balance with purchase detection.
///
/// Auth: API key stored in Keychain via APIKeyService.
///
/// Unlike monthly-quota providers, Stability AI uses prepaid credits with no automatic reset.
/// This provider detects purchases (balance increases) and tracks usage against the balance
/// at last purchase to calculate utilization.
///
/// Local history is stored in UserDefaults to support 7-day run rate estimation.
///
/// API: `GET https://api.stability.ai/v1/user/balance`
/// Response: `{ "credits": 4.523 }`
actor StableDiffusionProvider: UsageProvider {
    let id = ProviderId.stableDiffusion
    let pollInterval: TimeInterval = 600 // 10 min — balance changes slowly

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "StableDiffusionProvider")

    private let apiKeyReader: @Sendable () -> String?
    private let balanceFetcher: (@Sendable (String) async throws -> Double)?

    /// Parameters default to production behaviour; tests inject fakes.
    init(
        apiKeyReader: @escaping @Sendable () -> String? = { APIKeyService.read(for: .stableDiffusion) },
        balanceFetcher: (@Sendable (String) async throws -> Double)? = nil
    ) {
        self.apiKeyReader = apiKeyReader
        self.balanceFetcher = balanceFetcher
    }

    func checkConnection() async -> ProviderConnectionState {
        if let forced = DetectionScenario.current.forcedConnection { return forced }
        guard let apiKey = apiKeyReader() else {
            return .notInstalled // No API key = not connected
        }
        do {
            let (balance, _) = try await fetchBalanceRetryingNewKey(apiKey)
            return .connected(plan: String(format: "%.1f credits", balance))
        } catch {
            Self.log.warning("Stable Diffusion connection check failed: \(error.localizedDescription)")
            return ConnectionVerdict.state(
                after: error, cachedPlan: ConnectionVerdict.cachedPlan(for: .stableDiffusion))
        }
    }

    func fetchUsage() async throws -> ProviderUsageSnapshot {
        guard let apiKey = apiKeyReader() else {
            throw AppError.notAuthenticated
        }
        let (currentBalance, usedKey) = try await fetchBalanceRetryingNewKey(apiKey)

        // Update local history
        var history = BalanceHistory.load()
        history.resetIfKeyChanged(to: usedKey)

        // Detect purchase: balance went up meaningfully
        if currentBalance > (history.lastKnownBalance ?? 0) + 0.01 {
            history.cycleStartBalance = currentBalance
            history.cycleStartDate = Date()
        }

        // First run: seed cycle start with current balance
        if history.cycleStartBalance == nil {
            history.cycleStartBalance = currentBalance
            history.cycleStartDate = Date()
        }

        // Record daily snapshot for run rate calculation
        history.recordSnapshot(balance: currentBalance)
        history.lastKnownBalance = currentBalance
        history.save()

        return Self.mapToSnapshot(currentBalance: currentBalance, history: history)
    }

    // MARK: - API

    /// Same mid-swap guard as Runway: a 401 for a key that is no longer the stored one
    /// is retried once with the stored key rather than reported as revoked.
    /// Returns the balance and the key that got it.
    private func fetchBalanceRetryingNewKey(_ apiKey: String) async throws -> (Double, usedKey: String) {
        do {
            return (try await fetchBalance(apiKey: apiKey), apiKey)
        } catch let error as AppError where error.isTokenExpired {
            guard let current = apiKeyReader(), current != apiKey else { throw error }
            return (try await fetchBalance(apiKey: current), current)
        }
    }

    private func fetchBalance(apiKey: String) async throws -> Double {
        if let balanceFetcher { return try await balanceFetcher(apiKey) }
        var request = URLRequest(url: URL(string: "https://api.stability.ai/v1/user/balance")!)
        // A hung request (captive portal) must fail in seconds, not URLSession's 60.
        request.timeoutInterval = 20
        request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        let (data, response) = try await URLSession.shared.data(for: request)
        try validateResponse(response)

        let balanceResponse = try JSONDecoder().decode(StabilityBalanceResponse.self, from: data)
        return balanceResponse.credits
    }

    private func validateResponse(_ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else { return }
        switch http.statusCode {
        case 200...299: return
        case 401: throw AppError.tokenExpired
        case 429:
            let retryAfter = http.value(forHTTPHeaderField: "Retry-After").flatMap { TimeInterval($0) }
            throw AppError.rateLimited(retryAfter: retryAfter)
        default:
            throw AppError.httpError(statusCode: http.statusCode)
        }
    }

    // MARK: - Mapping

    nonisolated static func mapToSnapshot(
        currentBalance: Double,
        history: BalanceHistory,
        now: Date = Date()
    ) -> ProviderUsageSnapshot {
        let cycleStart = history.cycleStartBalance ?? currentBalance
        let used = max(cycleStart - currentBalance, 0)
        let utilization = cycleStart > 0 ? (used / cycleStart) * 100 : 0

        let dailyRate = history.averageDailyUsage(days: 7, now: now)
        let sublabel: String
        if dailyRate > 0.01 {
            let daysRemaining = Int(currentBalance / dailyRate)
            sublabel = String(format: "%.1f remaining · ~%dd at current pace", currentBalance, daysRemaining)
        } else {
            sublabel = String(format: "%.1f credits remaining", currentBalance)
        }

        // Estimated depletion date based on 7-day run rate
        let estimatedDepletion: Date
        if dailyRate > 0.01 {
            estimatedDepletion = now.addingTimeInterval(currentBalance / dailyRate * 86400)
        } else {
            estimatedDepletion = Date.distantFuture
        }

        let cycleStartDate = history.cycleStartDate ?? now
        let cycleDuration = max(estimatedDepletion.timeIntervalSince(cycleStartDate), 86400)

        return ProviderUsageSnapshot(
            shortWindow: WindowUsage(
                label: "Credits",
                utilization: min(utilization, 999),
                resetsAt: estimatedDepletion,
                windowDuration: cycleDuration,
                sublabelOverride: sublabel
            ),
            longWindow: nil,
            planLabel: String(format: "%.0f credits", cycleStart),
            extraUsage: nil,
            creditsBalance: String(format: "%.1f", currentBalance)
        )
    }
}

// MARK: - Response Model

private struct StabilityBalanceResponse: Decodable {
    let credits: Double
}

// MARK: - Local Balance History

/// Persists balance history locally for purchase detection and run rate calculation.
/// Stored in UserDefaults — small data, no network dependency.
/// Shared with RunwayProvider (also prepaid), which passes its own storage key.
struct BalanceHistory: Codable {
    var cycleStartBalance: Double?
    var cycleStartDate: Date?
    var lastKnownBalance: Double?
    /// Rolling daily snapshots — keep last 30 days
    var dailySnapshots: [DailySnapshot] = []
    /// Short one-way hash of the API key this history belongs to (never the key itself).
    /// Nil in histories saved before it existed.
    var keyFingerprint: String?

    /// A key for another account must not inherit this one's cycle: moving from a
    /// 1,000-credit account to a 100-credit one read as 90% used at once (audit A14).
    /// A history saved before fingerprints existed is adopted, not reset.
    mutating func resetIfKeyChanged(to apiKey: String) {
        let fingerprint = Self.fingerprint(of: apiKey)
        if let keyFingerprint, keyFingerprint != fingerprint {
            self = BalanceHistory()
        }
        keyFingerprint = fingerprint
    }

    static func fingerprint(of apiKey: String) -> String {
        SHA256.hash(data: Data(apiKey.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    struct DailySnapshot: Codable {
        let date: Date
        let balance: Double
    }

    mutating func recordSnapshot(balance: Double, now: Date = Date()) {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: now)

        if let last = dailySnapshots.last,
           calendar.isDate(last.date, inSameDayAs: today) {
            // Update today's entry with the latest balance
            dailySnapshots[dailySnapshots.count - 1] = DailySnapshot(date: today, balance: balance)
        } else {
            dailySnapshots.append(DailySnapshot(date: today, balance: balance))
        }

        // Prune to last 30 days
        let cutoff = calendar.date(byAdding: .day, value: -30, to: today) ?? today
        dailySnapshots = dailySnapshots.filter { $0.date >= cutoff }
    }

    /// Average daily credit consumption over the last N days.
    /// Returns 0 if insufficient history exists.
    func averageDailyUsage(days: Int, now: Date = Date()) -> Double {
        guard dailySnapshots.count >= 2 else { return 0 }

        let calendar = Calendar.current
        let cutoff = calendar.date(byAdding: .day, value: -days, to: now) ?? now
        let relevant = dailySnapshots.filter { $0.date >= cutoff }

        guard let oldest = relevant.first,
              let newest = relevant.last,
              oldest.date != newest.date else { return 0 }

        let totalUsed = oldest.balance - newest.balance
        guard totalUsed > 0 else { return 0 }

        let daysBetween = max(
            calendar.dateComponents([.day], from: oldest.date, to: newest.date).day ?? 1,
            1
        )
        return totalUsed / Double(daysBetween)
    }

    // MARK: - Persistence

    static let stabilityKey = "stableDiffusion_balanceHistory"

    static func load(key: String = stabilityKey) -> BalanceHistory {
        guard let data = AppDefaults.store.data(forKey: key),
              let history = try? JSONDecoder().decode(BalanceHistory.self, from: data) else {
            return BalanceHistory()
        }
        return history
    }

    func save(key: String = stabilityKey) {
        guard let data = try? JSONEncoder().encode(self) else { return }
        AppDefaults.store.set(data, forKey: key)
    }
}
