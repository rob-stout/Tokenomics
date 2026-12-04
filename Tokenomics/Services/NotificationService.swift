import Foundation
import UserNotifications
import os

// MARK: - Notification Center Protocol

/// Seam for injecting a fake UNUserNotificationCenter in integration tests.
/// Production code uses `UNUserNotificationCenter.current()` which cannot be
/// meaningfully overridden in the test process.
protocol NotificationCenterProtocol: Sendable {
    func add(_ request: UNNotificationRequest) async throws
    /// The status alone rather than `UNNotificationSettings`, which has no
    /// public initializer, so a test fake can report "authorized".
    func authorizationStatus() async -> UNAuthorizationStatus
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool
}

extension UNUserNotificationCenter: NotificationCenterProtocol {
    func authorizationStatus() async -> UNAuthorizationStatus {
        await notificationSettings().authorizationStatus
    }
}

// MARK: - Alert State

/// Per-(provider, window) state machine for hysteresis
private enum AlertState: String, Codable {
    /// Watching for threshold crossing upward
    case idle
    /// Notification already sent; waiting for utilization to drop below (threshold - 10%) before re-arming
    case alerted
    /// Hit 100% and said so; same re-arm rule as `alerted`
    case limitHit
}

// MARK: - Tab request

/// The provider whose notification was just clicked. The popover opens on its
/// tab instead of the usual pinned / most-used pick.
@MainActor
enum NotificationTabRequest {
    nonisolated static let providerKey = "providerId"
    static var pending: ProviderId?
}

// MARK: - Reset celebration

/// What the popover's celebration screen says: every provider that reset
/// since the popover last opened.
struct ResetCelebration: Equatable {
    struct Reset: Equatable {
        let providerId: ProviderId
        let windowLabel: String
    }
    let resets: [Reset]

    /// "Claude is ready again" / "Codex CLI and Gemini CLI are ready again" /
    /// "Claude, Codex CLI + 2 more are ready again".
    var title: String {
        let names = resets.map(\.providerId.poolLabel)
        switch names.count {
        case 1: return "\(names[0]) is ready again"
        case 2: return "\(names[0]) and \(names[1]) are ready again"
        default: return "\(names[0]), \(names[1]) + \(names.count - 2) more are ready again"
        }
    }

    /// One reset names its window; several just say usage reset.
    var subtitle: String {
        resets.count == 1
            ? "Your \(resets[0].windowLabel) reset. Ready to build!"
            : "Your usage reset. Ready to build!"
    }
}

// MARK: - NotificationService

/// Evaluates usage snapshots against per-provider thresholds and fires
/// macOS UserNotifications with hysteresis so the user isn't spammed.
///
/// Alert lifecycle per (provider, window):
/// - IDLE → fires notification → ALERTED when utilization ≥ threshold
/// - ALERTED → fires a "hit your limit" notification → LIMIT_HIT at 100%
/// - ALERTED / LIMIT_HIT → reset to IDLE when utilization drops below (threshold - 10%)
@MainActor
final class NotificationService: ObservableObject {

    // MARK: - Private State

    /// Keyed by "<providerId>_<windowKey>" to track state per combination.
    /// Persisted: kept in memory only, every relaunch (login, Sparkle update,
    /// quit and reopen) started from idle and re-sent the same alert while
    /// usage stayed above the threshold.
    private var alertStates: [String: PersistedAlert] {
        didSet { Self.saveAlertStates(alertStates) }
    }

    /// The most recently queued delivery. Each one waits for the one before it, so
    /// banners post in the order they were fired: two evaluations milliseconds apart
    /// (Refresh overlapping a poll) must not post the 90% alert after the 100% one
    /// under the same identifier. Tests wait on it before asserting.
    private var lastDelivery: Task<Void, Never>?

    /// Whether we've already received notification permission (or attempted to)
    private var permissionStatus: UNAuthorizationStatus = .notDetermined

    private let logger = Logger(subsystem: "com.robstout.tokenomics", category: "NotificationService")

    /// The notification center used to post requests. Injected for testing;
    /// defaults to the shared system center.
    private let notificationCenter: any NotificationCenterProtocol

    /// False only when a unit test didn't inject a center: the system one would
    /// then show real banners (or a permission prompt) from the test host.
    private let deliversNotifications: Bool

    // MARK: - Init

    init(notificationCenter: (any NotificationCenterProtocol)? = nil) {
        self.notificationCenter = notificationCenter ?? UNUserNotificationCenter.current()
        deliversNotifications = notificationCenter != nil || !RuntimeEnvironment.isRunningTests
        alertStates = Self.loadAlertStates()
        guard deliversNotifications else { return }
        Task { await refreshPermissionStatus() }
    }

    // MARK: - Public API

    /// Evaluate a fresh usage snapshot and fire notifications as appropriate.
    ///
    /// This should be called after every successful provider fetch.
    /// It is a no-op for providers in `authExpired` or `notInstalled`/`installedNoAuth` states.
    func evaluate(
        providerId: ProviderId,
        snapshot: ProviderUsageSnapshot,
        connection: ProviderConnectionState
    ) {
        // Skip disconnected / expired providers — nothing meaningful to report
        guard connection.isConnected else { return }

        let config = SettingsService.notificationConfig(for: providerId)
        trackExhaustion(providerId: providerId, snapshot: snapshot, config: config)
        guard config.isEnabled else { return }

        let alertWindow = SettingsService.alertWindow

        switch alertWindow {
        case .short:
            evaluateWindow(
                providerId: providerId,
                window: snapshot.shortWindow,
                windowKey: "short",
                config: config
            )
        case .long:
            // Fall back to the short window when the provider has no long window
            if let longWindow = snapshot.longWindow {
                evaluateWindow(
                    providerId: providerId,
                    window: longWindow,
                    windowKey: "long",
                    config: config
                )
            } else {
                evaluateWindow(
                    providerId: providerId,
                    window: snapshot.shortWindow,
                    windowKey: "short",
                    config: config
                )
            }
        case .both:
            evaluateWindow(
                providerId: providerId,
                window: snapshot.shortWindow,
                windowKey: "short",
                config: config
            )
            if let longWindow = snapshot.longWindow {
                evaluateWindow(
                    providerId: providerId,
                    window: longWindow,
                    windowKey: "long",
                    config: config
                )
            }
        }
    }

    // MARK: - Reset celebration

    /// Windows ("<providerId>_<windowKey>") that reached the alert threshold. Persisted so a reset
    /// that lands after a relaunch still gets celebrated.
    private static let exhaustedWindowsKey = "exhaustedWindows"
    /// Providers freed by a reset since the popover last opened ([providerId: window label]).
    /// The next popover open shows the celebration screen for them.
    nonisolated static let pendingCelebrationKey = "pendingResetCelebrations"

    /// Returns the pending celebration once, then clears it.
    func consumePendingCelebration() -> ResetCelebration? {
        let defaults = AppDefaults.store
        let pending = defaults.dictionary(forKey: Self.pendingCelebrationKey) as? [String: String] ?? [:]
        defaults.removeObject(forKey: Self.pendingCelebrationKey)
        // Fixed provider order so the names read the same way every time.
        let resets = ProviderId.allCases.compactMap { id in
            pending[id.rawValue].map { ResetCelebration.Reset(providerId: id, windowLabel: $0) }
        }
        return resets.isEmpty ? nil : ResetCelebration(resets: resets)
    }

    /// Celebrates only resets the user was waiting on: a window that reached
    /// their alert threshold and has since dropped below half of it (a real
    /// reset, not a rolling window drifting down a point). Ordinary resets
    /// never fire. If another window is still at or over the threshold, the
    /// user is still waiting on it, so we celebrate when that one resets.
    private func trackExhaustion(
        providerId: ProviderId,
        snapshot: ProviderUsageSnapshot,
        config: SettingsService.NotificationConfig
    ) {
        let threshold = Double(config.threshold)
        let defaults = AppDefaults.store
        var exhausted = Set(defaults.stringArray(forKey: Self.exhaustedWindowsKey) ?? [])
        var windows = [("short", snapshot.shortWindow)]
        if let longWindow = snapshot.longWindow { windows.append(("long", longWindow)) }

        var resetWindow: WindowUsage?
        for (windowKey, window) in windows {
            let key = "\(providerId.rawValue)_\(windowKey)"
            if window.utilization >= threshold {
                exhausted.insert(key)
            } else if window.utilization < threshold / 2, exhausted.remove(key) != nil {
                resetWindow = window
            }
        }
        defaults.set(Array(exhausted), forKey: Self.exhaustedWindowsKey)

        guard let resetWindow, !windows.contains(where: { $0.1.utilization >= threshold }) else { return }
        // Exhaustion is tracked either way so switching alerts back on later
        // still works, but a user who muted this provider gets neither the
        // banner nor the popover's celebration screen.
        guard config.isEnabled else { return }
        logger.info("Reset after exhaustion for \(providerId.rawValue) — celebrating")
        var pending = defaults.dictionary(forKey: Self.pendingCelebrationKey) as? [String: String] ?? [:]
        pending[providerId.rawValue] = resetWindow.label
        defaults.set(pending, forKey: Self.pendingCelebrationKey)
        fireResetNotification(providerId: providerId, window: resetWindow)
    }

    private func fireResetNotification(providerId: ProviderId, window: WindowUsage) {
        deliver { [self] in
            guard await ensurePermission() else { return }
            let content = UNMutableNotificationContent()
            content.title = "\(providerId.poolLabel) \(window.label) is ready again"
            content.body = "Your usage reset. Ready to build!"
            content.categoryIdentifier = "RESET_ALERT"
            content.userInfo = [NotificationTabRequest.providerKey: providerId.rawValue]
            let identifier = "\(providerId.rawValue)_reset"
            do {
                try await notificationCenter.add(
                    UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
                logger.info("Notification fired: \(identifier)")
            } catch {
                logger.error("Failed to deliver notification \(identifier): \(error)")
            }
        }
    }

    // MARK: - Private

    private func evaluateWindow(
        providerId: ProviderId,
        window: WindowUsage,
        windowKey: String,
        config: SettingsService.NotificationConfig
    ) {
        let stateKey = "\(providerId.rawValue)_\(windowKey)"
        let currentState = Self.carriedState(alertStates[stateKey], for: window, now: Date())
        if alertStates[stateKey]?.state != currentState || alertStates[stateKey]?.resetsAt != window.resetsAt {
            alertStates[stateKey] = PersistedAlert(state: currentState, resetsAt: window.resetsAt)
        }
        let utilization = window.utilization
        let threshold = Double(config.threshold)
        let hysteresisFloor = threshold - 10.0

        switch currentState {
        case .idle:
            if utilization >= threshold {
                // A threshold of 100 lands straight on the limit — one alert, not two.
                alertStates[stateKey] = PersistedAlert(state: utilization >= 100 ? .limitHit : .alerted,
                                                       resetsAt: window.resetsAt)
                logger.debug("Threshold crossed for \(providerId.rawValue)/\(windowKey): \(utilization)% >= \(threshold)%")
                fireNotification(
                    providerId: providerId,
                    window: window,
                    windowKey: windowKey,
                    utilization: utilization
                )
            }

        case .alerted:
            if utilization >= 100 {
                // Already warned; now say why requests stopped.
                alertStates[stateKey] = PersistedAlert(state: .limitHit, resetsAt: window.resetsAt)
                fireNotification(
                    providerId: providerId,
                    window: window,
                    windowKey: windowKey,
                    utilization: utilization
                )
            } else if utilization < hysteresisFloor {
                // Usage has dropped enough — re-arm for the next crossing
                alertStates[stateKey] = PersistedAlert(state: .idle, resetsAt: window.resetsAt)
                logger.debug("Re-armed \(providerId.rawValue)/\(windowKey): \(utilization)% < \(hysteresisFloor)%")
            }

        case .limitHit:
            if utilization < hysteresisFloor {
                // Usage has dropped enough — re-arm for the next crossing
                alertStates[stateKey] = PersistedAlert(state: .idle, resetsAt: window.resetsAt)
                logger.debug("Re-armed \(providerId.rawValue)/\(windowKey): \(utilization)% < \(hysteresisFloor)%")
            }
        }
    }

    /// Usage-alert title. Uses the pool's source-of-truth label (`poolLabel`) so
    /// the notification reads the same as the toggle / popover / widget — e.g.
    /// "Codex CLI at 90%", never the brand-ish "OpenAI at 90%". Pure + static for
    /// unit testing (see `PoolLabelAlignmentTests`). The window name rides in the
    /// title ("Claude 5-Hour Window at 100%") — a subtitle line looked odd.
    nonisolated static func usageAlertTitle(
        for providerId: ProviderId,
        windowLabel: String? = nil,
        utilization: Double
    ) -> String {
        let name = [providerId.poolLabel, windowLabel].compactMap { $0 }.joined(separator: " ")
        return "\(name) at \(Int(utilization))%"
    }

    /// Two lines: what's happening, then when it resets. At 100% the limit is
    /// already hit, so "may hit your limit soon" would be wrong.
    nonisolated static func usageAlertBody(resetText: String, utilization: Double) -> String {
        let headline = utilization >= 100 ? "You've hit your usage limit." : "You may hit your limit soon."
        return "\(headline)\n\(resetText)"
    }

    /// Exactly what a usage alert says. One builder so tests check the real text.
    nonisolated static func usageAlertText(
        for providerId: ProviderId,
        window: WindowUsage,
        utilization: Double
    ) -> (title: String, body: String) {
        (usageAlertTitle(for: providerId, windowLabel: window.label, utilization: utilization),
         usageAlertBody(resetText: window.resetTimeText, utilization: utilization))
    }

    private func fireNotification(
        providerId: ProviderId,
        window: WindowUsage,
        windowKey: String,
        utilization: Double
    ) {
        deliver { [self] in
            // Request permission lazily — only when we actually need to fire
            guard await ensurePermission() else {
                logger.info("Notification skipped — permission not granted for \(providerId.rawValue)")
                return
            }

            let content = UNMutableNotificationContent()
            let text = Self.usageAlertText(for: providerId, window: window, utilization: utilization)
            content.title = text.title
            content.body = text.body
            content.categoryIdentifier = "USAGE_ALERT"
            content.userInfo = [NotificationTabRequest.providerKey: providerId.rawValue]

            // Stable identifier prevents duplicate banners for the same provider+window
            let identifier = "\(providerId.rawValue)_\(windowKey)_alert"

            let request = UNNotificationRequest(
                identifier: identifier,
                content: content,
                trigger: nil // deliver immediately
            )

            do {
                try await notificationCenter.add(request)
                logger.info("Notification fired: \(identifier)")
            } catch {
                logger.error("Failed to deliver notification \(identifier): \(error)")
            }
        }
    }

    /// Returns `true` if notifications are (or become) authorized.
    /// Requests authorization the first time it is needed.
    private func ensurePermission() async -> Bool {
        guard deliversNotifications else { return false }
        await refreshPermissionStatus()

        switch permissionStatus {
        case .authorized, .provisional:
            return true
        case .notDetermined:
            do {
                let granted = try await notificationCenter
                    .requestAuthorization(options: [.alert, .sound])
                permissionStatus = granted ? .authorized : .denied
                logger.info("Notification permission request result: granted=\(granted)")
                return granted
            } catch {
                logger.error("Permission request threw: \(error)")
                return false
            }
        case .denied, .ephemeral:
            return false
        @unknown default:
            return false
        }
    }

    private func refreshPermissionStatus() async {
        permissionStatus = await notificationCenter.authorizationStatus()
    }

    private func deliver(_ work: @escaping @MainActor () async -> Void) {
        let previous = lastDelivery
        lastDelivery = Task {
            await previous?.value
            await work()
        }
    }

    /// Waits for every notification queued so far (each waits for the one before
    /// it), including any queued while waiting. Tests call this before counting
    /// what reached the (fake) center.
    func waitForDeliveries() async {
        while let last = lastDelivery {
            await last.value
            if lastDelivery == last { return }
        }
    }

    // MARK: - Persisted alert state

    /// One window's alert state plus the reset time it was recorded against.
    private struct PersistedAlert: Codable, Equatable {
        let state: AlertState
        let resetsAt: Date
    }

    nonisolated static let alertStatesKey = "notificationAlertStates"

    /// The state to continue from. A stored alert belongs to the window it was
    /// sent for: once that window's reset time has passed and the provider
    /// reports a later one, it's a new window and starts idle. Both conditions
    /// are needed: rolling windows nudge `resetsAt` forward on every poll, and
    /// some sources keep reporting a reset time that has already passed until
    /// a new session starts, which alone would re-fire on every poll.
    private static func carriedState(_ stored: PersistedAlert?, for window: WindowUsage, now: Date) -> AlertState {
        guard let stored else { return .idle }
        if stored.resetsAt <= now && window.resetsAt > stored.resetsAt { return .idle }
        return stored.state
    }

    private static func loadAlertStates() -> [String: PersistedAlert] {
        guard let data = AppDefaults.store.data(forKey: alertStatesKey) else { return [:] }
        do {
            return try JSONDecoder().decode([String: PersistedAlert].self, from: data)
        } catch {
            // Unreadable state only risks one repeated alert; start clean.
            Logger(subsystem: "com.robstout.tokenomics", category: "NotificationService")
                .error("Discarding unreadable alert states: \(error)")
            return [:]
        }
    }

    private static func saveAlertStates(_ states: [String: PersistedAlert]) {
        do {
            AppDefaults.store.set(try JSONEncoder().encode(states), forKey: alertStatesKey)
        } catch {
            Logger(subsystem: "com.robstout.tokenomics", category: "NotificationService")
                .error("Couldn't save alert states: \(error)")
        }
    }
}
