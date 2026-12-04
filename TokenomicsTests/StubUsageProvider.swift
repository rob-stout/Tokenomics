import Foundation
@testable import Tokenomics

/// Scriptable provider for view-model state-machine tests. No network, no credentials.
actor StubUsageProvider: UsageProvider {
    let id: ProviderId
    let pollInterval: TimeInterval = 60

    private var connection: ProviderConnectionState
    private var result: Result<ProviderUsageSnapshot, AppError>
    private var checkDelay: Duration?
    private(set) var fetchCount = 0

    init(
        id: ProviderId,
        connection: ProviderConnectionState = .connected(plan: "Pro"),
        result: Result<ProviderUsageSnapshot, AppError> = .failure(.networkUnavailable),
        checkDelay: Duration? = nil
    ) {
        self.id = id
        self.connection = connection
        self.result = result
        self.checkDelay = checkDelay
    }

    func set(connection: ProviderConnectionState) { self.connection = connection }
    func set(result: Result<ProviderUsageSnapshot, AppError>) { self.result = result }

    func checkConnection() async -> ProviderConnectionState {
        if let checkDelay { try? await Task.sleep(for: checkDelay) }
        return connection
    }

    func fetchUsage() async throws -> ProviderUsageSnapshot {
        fetchCount += 1
        return try result.get()
    }

    /// A low, far-from-reset reading: below every alert threshold, so no notification logic fires.
    static func snapshot(_ utilization: Double = 12, plan: String = "API") -> ProviderUsageSnapshot {
        ProviderUsageSnapshot(
            shortWindow: WindowUsage(label: "Credits", utilization: utilization,
                                     resetsAt: Date().addingTimeInterval(86_400), windowDuration: 30 * 86_400),
            longWindow: nil, planLabel: plan, extraUsage: nil, creditsBalance: nil
        )
    }
}
