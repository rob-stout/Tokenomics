import Foundation
import os

/// Manages periodic polling with per-provider intervals and activity-aware sleep/wake.
///
/// Ticks every 60s. On each tick, checks which providers are due for a fetch
/// based on their individual `pollInterval`. Local providers (Codex, Gemini)
/// poll every minute; remote providers (Claude) poll less frequently.
///
/// When idle (no activity for `idleTimeout`): network providers keep polling, but no
/// more often than `idleInterval`. Stopping outright would freeze the menu bar and
/// widgets for anyone whose tools ActivityMonitor can't see. Local-file providers
/// (Codex, Gemini, the browser-fed pools) cost nothing to read and keep their own
/// interval even when idle.
/// When activity resumes: providers go back to their own interval on the next tick.
/// Rate-limit backoff lives inside each provider's fetch, so slower polling never
/// bypasses it.
actor PollingService {
    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "PollingService")

    private var task: Task<Void, Never>?
    private let tickInterval: TimeInterval
    /// One task per provider fetch in flight. Each provider runs on its own, so a slow or
    /// hung one (captive portal, stuck subprocess) can't hold up the others or the tick.
    private var inFlight: [ProviderId: Task<Void, Never>] = [:]
    private let idleTimeout: TimeInterval
    private let idleInterval: TimeInterval
    private var lastActivity: Date = Date()
    private var storedAction: (@Sendable (ProviderId) async -> Void)?
    private var providerSchedules: [ProviderId: ProviderSchedule] = [:]

    struct ProviderSchedule {
        let interval: TimeInterval
        var lastFetched: Date?

        /// Providers polled this often read local files only, so idling them saves nothing.
        static let localReadInterval: TimeInterval = 60

        /// `idleInterval` is a floor applied while idle to network providers; it never
        /// speeds a provider up, and local-file providers ignore it.
        func isDue(now: Date, idleInterval: TimeInterval? = nil) -> Bool {
            guard let last = lastFetched else { return true }
            let floor = interval <= Self.localReadInterval ? 0 : (idleInterval ?? 0)
            let effective = max(interval, floor)
            return now.timeIntervalSince(last) >= effective
        }
    }

    /// `tickInterval` is a test seam; the app checks once a minute.
    init(idleTimeout: TimeInterval = 540, idleInterval: TimeInterval = 900, tickInterval: TimeInterval = 60) {
        // 9 min idle, then every 15 min
        self.tickInterval = tickInterval
        self.idleTimeout = idleTimeout
        self.idleInterval = idleInterval
    }

    var isRunning: Bool { task != nil }

    /// Register a provider's poll interval
    func registerProvider(_ id: ProviderId, interval: TimeInterval) {
        providerSchedules[id] = ProviderSchedule(interval: interval, lastFetched: nil)
    }

    /// Record external activity (e.g. filesystem change in ~/.claude).
    /// Returns polling to each provider's normal cadence.
    func noteActivity() {
        if isIdle { Self.log.info("Activity resumed — back to normal polling cadence") }
        lastActivity = Date()
    }

    /// Whether enough time has passed since last activity to consider idle.
    var isIdle: Bool {
        Date().timeIntervalSince(lastActivity) > idleTimeout
    }

    /// Starts polling, calling the provided closure with each provider ID when it's due.
    /// No-op if polling is already active.
    func start(action: @escaping @Sendable (ProviderId) async -> Void) {
        storedAction = action
        guard task == nil else { return }
        lastActivity = Date()
        Self.log.info("Polling starting")
        startLoop(action: action)
    }

    func stop() {
        Self.log.info("Polling stopping")
        task?.cancel()
        task = nil
        for fetch in inFlight.values { fetch.cancel() }
        inFlight.removeAll()
        storedAction = nil
    }

    /// Providers whose data is older than their normal interval, marked as fetched.
    /// Used when the popover opens: ignores the idle slowdown because someone is
    /// about to look at the numbers. Marking them here also keeps repeated opens
    /// from hammering a provider that keeps failing.
    func claimStaleProviders(now: Date = Date()) -> [ProviderId] {
        let due = providerSchedules.filter { $0.value.isDue(now: now) }.map(\.key)
        for id in due { providerSchedules[id]?.lastFetched = now }
        return due
    }

    /// Mark a provider as just-fetched (called after manual refresh)
    func markFetched(_ id: ProviderId) {
        providerSchedules[id]?.lastFetched = Date()
    }

    // MARK: - Private

    private func startLoop(action: @escaping @Sendable (ProviderId) async -> Void) {
        task = Task {
            // Fetch all providers immediately on start/wake
            let now = Date()
            let initialIds = Array(providerSchedules.keys)
            Self.log.info("Polling loop started — initial tick for \(initialIds.map(\.rawValue).joined(separator: ", "))")
            for id in initialIds {
                launch(id, at: now, action: action)
            }

            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(tickInterval))
                guard !Task.isCancelled else { break }

                let idleFloor: TimeInterval? = isIdle ? idleInterval : nil

                // Check which providers are due
                let now = Date()
                let dueIds = providerSchedules.filter { $0.value.isDue(now: now, idleInterval: idleFloor) }.map(\.key)
                if !dueIds.isEmpty {
                    Self.log.debug("Ticking providers: \(dueIds.map(\.rawValue).joined(separator: ", "))")
                }
                for id in dueIds {
                    launch(id, at: now, action: action)
                }
            }
        }
    }

    /// Starts one provider's fetch without waiting for it. A provider whose previous
    /// fetch is still running is skipped rather than stacked up behind itself.
    private func launch(_ id: ProviderId, at now: Date, action: @escaping @Sendable (ProviderId) async -> Void) {
        guard inFlight[id] == nil else {
            Self.log.info("\(id.rawValue) is still fetching — skipping this tick")
            return
        }
        providerSchedules[id]?.lastFetched = now
        inFlight[id] = Task {
            await action(id)
            self.finished(id)
        }
    }

    private func finished(_ id: ProviderId) {
        inFlight[id] = nil
    }
}
