import Foundation

/// What a failed connection check means for a provider that has a credential.
///
/// Only a definite answer from the provider may change the connection: a rejected
/// credential is `.authExpired` (so a revoked key keeps its "API key no longer works"
/// message), and the provider can say the account has no access. Anything else —
/// offline, timeout, DNS, 429, 5xx, an unreadable response — says nothing about the
/// credential, so the provider stays connected under its last known plan and the
/// fetch error is shown instead. Hiding a provider because Wi-Fi wasn't up yet made
/// its tab, ring share and widget row disappear (audit A1). `ClaudeProvider` follows
/// the same rule.
enum ConnectionVerdict {
    static func state(
        after error: Error,
        cachedPlan: String,
        noAccess: (AppError) -> Bool = { _ in false }
    ) -> ProviderConnectionState {
        guard let appError = error as? AppError else { return .connected(plan: cachedPlan) }
        if appError.isTokenExpired { return .authExpired }
        if noAccess(appError) { return .installedNoAuth }
        return .connected(plan: cachedPlan)
    }

    /// The plan label from the last successful reading, or `fallback` if there is none.
    static func cachedPlan(for id: ProviderId, fallback: String = "") -> String {
        SettingsService.cachedUsage(for: id)?.snapshot.planLabel ?? fallback
    }
}
