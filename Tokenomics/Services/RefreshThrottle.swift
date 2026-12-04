import Foundation
import os

/// Spaces out refreshes that don't come from the popover's own refresh button:
/// the widget ↻ (`tokenomics://refresh`), the Spotlight/Shortcuts Refresh
/// intent and ⌘R. Each one polls every provider, Claude included, and Claude
/// answers repeated calls with a 429 that backs polling off for up to an hour.
/// Quick repeat taps are therefore dropped while a refresh is running or for
/// a minute after the last one.
@MainActor
enum RefreshThrottle {
    nonisolated static let minimumGap: TimeInterval = 60

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "RefreshThrottle")
    private static var lastRefresh: Date?

    /// Whether a fetch is already running. Set once at launch by the menu bar
    /// label, which owns the view model; until then nothing counts as running.
    static var isRefreshInProgress: @MainActor () -> Bool = { false }

    /// Asks the view model to refresh unless the throttle says no. Returns
    /// whether the request went through.
    @discardableResult
    static func requestRefresh(now: Date = Date()) -> Bool {
        guard accept(now: now) else { return false }
        NotificationCenter.default.post(name: .tokenomicsBridgeRefreshRequested, object: nil)
        return true
    }

    /// Records the refresh as started if the throttle allows it.
    static func accept(now: Date = Date()) -> Bool {
        guard allows(lastRefresh: lastRefresh, now: now, isRefreshing: isRefreshInProgress()) else {
            log.info("Refresh skipped: one is running or ran under \(Int(minimumGap))s ago")
            return false
        }
        lastRefresh = now
        return true
    }

    /// The popover's refresh button always runs; it only starts the gap.
    static func noteRefresh(now: Date = Date()) {
        lastRefresh = now
    }

    nonisolated static func allows(
        lastRefresh: Date?,
        now: Date,
        isRefreshing: Bool,
        minimumGap: TimeInterval = minimumGap
    ) -> Bool {
        guard !isRefreshing else { return false }
        guard let lastRefresh else { return true }
        return now.timeIntervalSince(lastRefresh) >= minimumGap
    }
}
