import Foundation
import WidgetKit

/// Shares usage data between the main app and widget extension via the App Group container.
///
/// Uses file-based storage instead of UserDefaults to avoid CFPrefs issues
/// when the main app is non-sandboxed but the widget extension is sandboxed.
enum WidgetDataStore {
    static let appGroupId = "group.com.robstout.tokenomics"

    /// Shared file URL inside the App Group container
    private static var sharedFileURL: URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroupId)?
            .appendingPathComponent("widget-data.json")
    }

    // MARK: - Shared Data Model

    /// Lightweight struct for widget consumption — contains only what widgets need
    struct WidgetSnapshot: Codable {
        let providers: [ProviderEntry]
        let updatedAt: Date
        /// Whether the brand-aggregation layout is enabled at snapshot time.
        /// Stamped by the main app so the widget extension (a separate process
        /// without access to the app's UserDefaults domain) can gate the
        /// brand-grouping rendering path correctly.
        ///
        /// Nil in legacy snapshots written before 5.6.B — widget treats nil
        /// as false (flag-off) so the old layout is preserved.
        let brandAggregationEnabled: Bool?

        // Backward-compatible init: callers that don't supply brandAggregationEnabled
        // (tests, placeholder, legacy decode) default to nil → flag off.
        init(providers: [ProviderEntry], updatedAt: Date, brandAggregationEnabled: Bool? = nil) {
            self.providers = providers
            self.updatedAt = updatedAt
            self.brandAggregationEnabled = brandAggregationEnabled
        }

        /// Convenience accessor — defaults nil to false so rendering code
        /// can use this without optional gymnastics.
        var isBrandAggregationEnabled: Bool {
            brandAggregationEnabled ?? false
        }

        struct ProviderEntry: Codable {
            let id: String
            let displayName: String
            let shortLabel: String
            let shortWindow: WindowEntry
            /// Nil for providers that only expose a single usage metric.
            let longWindow: WindowEntry?
            let planLabel: String
            /// Brand grouping key — set to the parent BrandId.rawValue when
            /// brand-aggregation rendering is active. Nil in legacy snapshots
            /// so existing widgets decode cleanly (no migration needed).
            ///
            /// The widget renderer reads this only when FeatureFlags.brandAggregation
            /// is on; the flag-off code path never touches this field.
            let brandId: String?

            /// Icon asset base name, baked from `ProviderId.iconBaseName`. The
            /// widget is a separate process and used to keep its own id→asset map,
            /// which drifted (ChatGPT/Gemini-app rendered "?"). Baking it here keeps
            /// the icon aligned with the app. Nil in legacy snapshots → widget
            /// falls back to its local map.
            let iconBaseName: String?

            /// SF Symbol for the pool's tracking surface (puzzlepiece.extension /
            /// terminal), baked from `ProviderId.surfaceSymbol`. Drives the corner
            /// badge that disambiguates same-brand pools (both OpenAI pools share
            /// the OpenAI mark; both Google pools share the Gemini mark). Nil for
            /// API-key pools and legacy snapshots.
            let surfaceSymbol: String?

            /// When this pool's numbers were read (`ProviderState.lastSynced`). Lets the
            /// widget show each row's own age. Nil in legacy snapshots.
            let lastSynced: Date?

            // Backward-compatible memberwise init so all existing call sites that
            // omit the newer fields keep compiling without changes.
            init(
                id: String,
                displayName: String,
                shortLabel: String,
                shortWindow: WindowEntry,
                longWindow: WindowEntry?,
                planLabel: String,
                brandId: String? = nil,
                iconBaseName: String? = nil,
                surfaceSymbol: String? = nil,
                lastSynced: Date? = nil
            ) {
                self.id = id
                self.displayName = displayName
                self.shortLabel = shortLabel
                self.shortWindow = shortWindow
                self.longWindow = longWindow
                self.planLabel = planLabel
                self.brandId = brandId
                self.iconBaseName = iconBaseName
                self.surfaceSymbol = surfaceSymbol
                self.lastSynced = lastSynced
            }
        }

        struct WindowEntry: Codable {
            let label: String
            let utilization: Double
            let resetsAt: Date
            let windowDuration: TimeInterval
            /// Neutral text for windows with no active reset cycle (nil `resetsAt`
            /// from the API, mapped to `.distantFuture` upstream as a pace sentinel).
            /// Mirrors `WindowUsage.sublabelOverride` — see ClaudeProvider/CodexProvider.
            /// Nil in legacy snapshots so existing widgets decode cleanly (no migration
            /// needed), same pattern as `brandId`/`iconBaseName`/`surfaceSymbol` above.
            let sublabelOverride: String?

            // Backward-compatible memberwise init so existing call sites that omit
            // sublabelOverride (tests, legacy decode) keep compiling without changes.
            init(
                label: String,
                utilization: Double,
                resetsAt: Date,
                windowDuration: TimeInterval,
                sublabelOverride: String? = nil
            ) {
                self.label = label
                self.utilization = utilization
                self.resetsAt = resetsAt
                self.windowDuration = windowDuration
                self.sublabelOverride = sublabelOverride
            }

            /// Abbreviated reset time for widget display (e.g. "2h 30m", "Tomorrow").
            /// Returns `sublabelOverride` verbatim when set — callers must not wrap
            /// it in their own "Resets in ..." phrasing (see SmallWidgetView).
            var shortTimeUntilReset: String { shortTimeUntilReset(now: Date()) }

            func shortTimeUntilReset(now: Date, calendar: Calendar = .current, locale: Locale = .current) -> String {
                if let sublabelOverride { return sublabelOverride }

                let interval = resetsAt.timeIntervalSince(now)
                guard interval > 0 else { return "Now" }

                let hours = Int(interval) / 3600
                let minutes = (Int(interval) % 3600) / 60

                if hours >= 24 {
                    if calendar.isDate(resetsAt, inSameDayAs: now) {
                        return "Today"
                    } else if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now),
                              calendar.isDate(resetsAt, inSameDayAs: tomorrow) {
                        return "Tomorrow"
                    } else {
                        let formatter = DateFormatter()
                        formatter.locale = locale
                        formatter.timeZone = calendar.timeZone
                        formatter.dateFormat = "EEE"
                        return formatter.string(from: resetsAt)
                    }
                } else if hours > 0 {
                    return "\(hours)h \(minutes)m"
                } else {
                    return "\(minutes)m"
                }
            }

            /// Pace: how far through the window we are (0–1)
            var pace: Double { pace(now: Date()) }

            func pace(now: Date) -> Double {
                guard windowDuration > 0 else { return 0 }
                let remaining = max(resetsAt.timeIntervalSince(now), 0)
                let elapsed = windowDuration - min(remaining, windowDuration)
                return min(max(elapsed / windowDuration, 0), 1)
            }
        }
    }

    // MARK: - Write (Main App Only)

    /// Writes the current provider states to shared storage for widget consumption.
    /// Call this after each successful provider fetch.
    ///
    /// This method uses main app types (ProviderId, ProviderUsageSnapshot) and is
    /// not compiled in the widget extension target.
    #if !WIDGET_EXTENSION
    /// Builds the snapshot entries from provider states. Pure (no I/O) so the
    /// label bake is unit-testable — see `PoolLabelAlignmentTests`.
    static func makeEntries(
        providers: [(ProviderId, ProviderUsageSnapshot)],
        syncedAt: [ProviderId: Date] = [:]
    ) -> [WidgetSnapshot.ProviderEntry] {
        providers.map { id, snapshot in
            WidgetSnapshot.ProviderEntry(
                id: id.rawValue,
                // The widget is a separate process and can't call ProviderId, so
                // the app bakes the source-of-truth pool label into the snapshot
                // here. Per-pool rows in the widget render this; brand headers use
                // the brandId→brand name map. Must be `poolLabel`, not displayName.
                displayName: id.poolLabel,
                shortLabel: id.shortLabel,
                shortWindow: .init(
                    label: widgetLabel(snapshot.shortWindow.label),
                    utilization: snapshot.shortWindow.utilization,
                    resetsAt: snapshot.shortWindow.resetsAt,
                    windowDuration: snapshot.shortWindow.windowDuration,
                    sublabelOverride: widgetSublabel(snapshot.shortWindow.sublabelOverride)
                ),
                longWindow: snapshot.longWindow.map { long in
                    .init(
                        label: widgetLabel(long.label),
                        utilization: long.utilization,
                        resetsAt: long.resetsAt,
                        windowDuration: long.windowDuration,
                        sublabelOverride: widgetSublabel(long.sublabelOverride)
                    )
                },
                planLabel: snapshot.planLabel,
                // Stamp the brand key on every entry so the medium/large
                // brand-aggregation renderer can group sub-rows by parent.
                // The flag-off code path ignores this field entirely.
                brandId: id.brand.rawValue,
                // Bake the icon + surface so the widget renders them from the SoT
                // instead of its own drift-prone copies.
                iconBaseName: id.iconBaseName,
                surfaceSymbol: id.surfaceSymbol,
                lastSynced: syncedAt[id]
            )
        }
    }

    /// `fileURL` is a test seam: tests pass a temp file so they never touch the
    /// real App Group container (which would overwrite the user's live widget
    /// data, and on macOS 15+ blocks unentitled ad-hoc builds anyway).
    ///
    /// `syncedAt` is each pool's read time. The snapshot's `updatedAt` — the widget's
    /// "updated" label — is the OLDEST of them, so a provider that keeps fetching can't
    /// make frozen numbers from another look fresh. Without any it falls back to now.
    ///
    /// Returns whether anything was written. A payload whose numbers and labels match
    /// the file is skipped: polls run every minute for several providers and stamp a new
    /// read time each time, and reloading widget timelines that often for no change
    /// would burn WidgetKit's reload budget. Read times alone don't count as a change,
    /// except that the file is refreshed once its "updated" time is `ageRefreshInterval`
    /// old, so the age the widget shows stays close to the truth. Skipping never makes
    /// data look fresher than it is: the file keeps the older time.
    @discardableResult
    static func write(
        providers: [(ProviderId, ProviderUsageSnapshot)],
        syncedAt: [ProviderId: Date] = [:],
        to fileURL: URL? = nil,
        now: Date = Date()
    ) -> Bool {
        let entries = makeEntries(providers: providers, syncedAt: syncedAt)

        let widgetSnapshot = WidgetSnapshot(
            providers: entries,
            updatedAt: entries.compactMap(\.lastSynced).min() ?? now,
            // Stamp the flag so the widget extension (a separate process) can
            // read the value that was current when the snapshot was written.
            brandAggregationEnabled: FeatureFlags.brandAggregation
        )

        // A test that forgets the seam must still never reach the real widgets.
        let liveFileURL = RuntimeEnvironment.isRunningTests ? nil : sharedFileURL
        guard let url = fileURL ?? liveFileURL,
              let data = try? stableEncoder.encode(widgetSnapshot) else { return false }

        if let existing = read(from: url),
           sameContent(existing, widgetSnapshot),
           now.timeIntervalSince(existing.updatedAt) < ageRefreshInterval {
            return false
        }

        // Ensure the directory exists
        try? FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )

        try? data.write(to: url, options: .atomic)

        // Tell WidgetKit to refresh — only for the real shared file, so test
        // writes don't reload the user's widgets.
        if fileURL == nil {
            Task { @MainActor in WidgetReloadGate.reload() }
        }
        return true
    }

    /// How old the file's "updated" time may get before an unchanged poll rewrites it
    /// anyway. A few reloads an hour at most, instead of one per poll.
    static let ageRefreshInterval: TimeInterval = 15 * 60

    /// Stable key order, so equal snapshots encode to identical bytes.
    private static var stableEncoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return encoder
    }

    /// Whether two snapshots differ only in their read times (`updatedAt`, per-entry
    /// `lastSynced`), which change on every successful poll even when nothing else does.
    /// Compared as JSON with those keys removed, so a field added to the snapshot later
    /// counts as content without this needing an update.
    private static func sameContent(_ lhs: WidgetSnapshot, _ rhs: WidgetSnapshot) -> Bool {
        guard let left = contentJSON(lhs), let right = contentJSON(rhs) else { return false }
        return left == right
    }

    private static func contentJSON(_ snapshot: WidgetSnapshot) -> Data? {
        guard let data = try? stableEncoder.encode(snapshot),
              var object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        object.removeValue(forKey: "updatedAt")
        if let providers = object["providers"] as? [[String: Any]] {
            object["providers"] = providers.map { entry in
                var entry = entry
                entry.removeValue(forKey: "lastSynced")
                return entry
            }
        }
        return try? JSONSerialization.data(withJSONObject: object, options: .sortedKeys)
    }

    /// Shorten labels for widget display: "5-Hour Window" → "5-Hour", "Tokens Today" → "Tokens"
    private static func widgetLabel(_ label: String) -> String {
        label
            .replacingOccurrences(of: " Window", with: "")
            .replacingOccurrences(of: " Today", with: "")
    }

    /// Shortens sublabel overrides that are too wide for the small widget's
    /// countdown line (e.g. ClaudeProvider/CodexProvider's "No active session").
    /// Other overrides (usage counts like "120 / 500 used") already fit and
    /// pass through unchanged.
    private static func widgetSublabel(_ override: String?) -> String? {
        override?.replacingOccurrences(of: "No active session", with: "No session")
    }
    #endif

    // MARK: - Read (Widget Extension)

    /// Reads the latest snapshot from shared storage.
    static func read(from fileURL: URL? = nil) -> WidgetSnapshot? {
        guard let url = fileURL ?? sharedFileURL,
              let data = try? Data(contentsOf: url),
              let snapshot = try? JSONDecoder().decode(WidgetSnapshot.self, from: data) else {
            return nil
        }
        return snapshot
    }
}

/// Reloading a widget's timeline cuts short any animation it's mid-way through.
/// A widget ↻ tap starts a 600ms turn and, at about the same moment, asks the
/// app to refresh — whose data writes would otherwise land mid-turn. `hold`
/// defers reloads until the turn is done; writes made meanwhile go out as one.
@MainActor
enum WidgetReloadGate {
    private static var heldUntil = Date.distantPast
    private static var isReloadScheduled = false

    static func hold(for seconds: TimeInterval) {
        heldUntil = max(heldUntil, Date().addingTimeInterval(seconds))
    }

    static func reload() {
        let wait = heldUntil.timeIntervalSinceNow
        guard wait > 0 else {
            WidgetCenter.shared.reloadAllTimelines()
            return
        }
        guard !isReloadScheduled else { return }
        isReloadScheduled = true
        Task {
            try? await Task.sleep(for: .seconds(wait))
            isReloadScheduled = false
            reload()
        }
    }
}
