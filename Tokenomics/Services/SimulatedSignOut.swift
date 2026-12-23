import Foundation
import os

/// Debug-only "Simulate signed out": makes Tokenomics act as if a service were
/// installed (or available) but not signed in, without touching the real sign-in.
///
/// Why in memory only: a persisted debug flag once left a beta silently showing fake
/// data, so every switch is off on launch. Why per provider id and not per provider
/// object: onboarding connectors build their own provider instances, and they must
/// see the same switch as the popover's polling.
///
/// The verdict reported while on is fixed when the switch turns on (see
/// `signedOutState(for:real:)`), so polling while simulated makes no network calls.
final class SimulatedSignOut: Sendable {
    static let shared = SimulatedSignOut()

    /// Services whose "signed out" can be simulated faithfully. Left out on purpose:
    /// - API-key services (Runway, Stability AI): their connect flow saves the pasted key
    ///   into the real keychain item, so testing it would overwrite the real key.
    /// - ElevenLabs: reads either a saved API key or the extension, so "signed out" has
    ///   no single meaning, and its API-key half has the same keychain-write problem.
    static let supported: [ProviderId] =
        [.claude, .codex, .gemini, .copilot, .cursor, .grokBot] + WebCompanionProvider.webOnlyPools

    private let verdicts = OSAllocatedUnfairLock<[ProviderId: ProviderConnectionState]>(initialState: [:])
    private let debugToolsAvailable: @Sendable () -> Bool

    init(debugToolsAvailable: @escaping @Sendable () -> Bool = { BuildInfo.showsDebugTools }) {
        self.debugToolsAvailable = debugToolsAvailable
    }

    /// What `id` reports while simulated, or nil when its switch is off.
    func signedOutState(for id: ProviderId) -> ProviderConnectionState? {
        verdicts.withLock { $0[id] }
    }

    /// Turns the switch on (with the state to report) or off (`nil`). Returns false,
    /// and leaves it off, when debug tools are unavailable or the service isn't supported.
    @discardableResult
    func set(_ state: ProviderConnectionState?, for id: ProviderId) -> Bool {
        guard let state else {
            verdicts.withLock { $0[id] = nil }
            return true
        }
        guard debugToolsAvailable(), Self.supported.contains(id) else { return false }
        verdicts.withLock { $0[id] = state }
        return true
    }

    /// The honest "not signed in" state for each kind of service.
    /// - Extension-fed web services: no reading arrives, which the app shows as not set up.
    /// - Sign-in tools (CLIs, Cursor, Copilot via gh): installed but not signed in, unless
    ///   the tool isn't installed at all (`real` is `.notInstalled`).
    static func signedOutState(for id: ProviderId, real: ProviderConnectionState) -> ProviderConnectionState {
        if WebCompanionProvider.webOnlyPools.contains(id) { return .notInstalled }
        return real == .notInstalled ? .notInstalled : .installedNoAuth
    }
}

/// Wraps a provider so the "Simulate signed out" switch is honored everywhere that
/// provider is asked for its state: the popover's polling, connection checks, and the
/// onboarding connectors (which only learn about sign-in through `checkConnection()`).
actor SimulatedSignOutProvider: UsageProvider {
    nonisolated let id: ProviderId
    nonisolated let pollInterval: TimeInterval
    /// The real provider; used when the switch is off and to work out the verdict.
    nonisolated let base: any UsageProvider
    private let gate: SimulatedSignOut

    init(_ base: any UsageProvider, id: ProviderId, pollInterval: TimeInterval, gate: SimulatedSignOut = .shared) {
        self.base = base
        self.id = id
        self.pollInterval = pollInterval
        self.gate = gate
    }

    func checkConnection() async -> ProviderConnectionState {
        if let simulated = gate.signedOutState(for: id) { return simulated }
        return await base.checkConnection()
    }

    func fetchUsage() async throws -> ProviderUsageSnapshot {
        // Same error a real sign-out produces, so callers re-check and land on the
        // not-signed-in state through their normal path.
        if gate.signedOutState(for: id) != nil { throw AppError.notAuthenticated }
        return try await base.fetchUsage()
    }
}

extension SimulatedSignOutProvider {
    // One per concrete type: an actor's `let` can be read without `await` only when
    // the concrete type is known, and `pollInterval` must be available synchronously.
    static func wrapping(_ p: ClaudeProvider) -> SimulatedSignOutProvider { .init(p, id: p.id, pollInterval: p.pollInterval) }
    static func wrapping(_ p: CodexProvider) -> SimulatedSignOutProvider { .init(p, id: p.id, pollInterval: p.pollInterval) }
    static func wrapping(_ p: GeminiProvider) -> SimulatedSignOutProvider { .init(p, id: p.id, pollInterval: p.pollInterval) }
    static func wrapping(_ p: CopilotProvider) -> SimulatedSignOutProvider { .init(p, id: p.id, pollInterval: p.pollInterval) }
    static func wrapping(_ p: CursorProvider) -> SimulatedSignOutProvider { .init(p, id: p.id, pollInterval: p.pollInterval) }
    static func wrapping(_ p: GrokBotProvider) -> SimulatedSignOutProvider { .init(p, id: p.id, pollInterval: p.pollInterval) }
    static func wrapping(_ p: WebCompanionProvider) -> SimulatedSignOutProvider { .init(p, id: p.id, pollInterval: p.pollInterval) }
}
