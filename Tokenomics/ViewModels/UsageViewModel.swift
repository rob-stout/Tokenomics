import SwiftUI

/// Main view model orchestrating multiple AI usage providers
///
/// `@Observable` (not `ObservableObject`): SwiftUI tracks exactly which
/// properties each view reads, so a view only redraws when something it
/// reads changes. With `ObservableObject`, *any* change — opening Settings,
/// switching tabs, a sheet flag — redrew every view holding the view model,
/// including the menu bar label.
@MainActor
@Observable
final class UsageViewModel {

    // MARK: - Bridge services (injected from AppDelegate)
    //
    // UsageViewModel doesn't own these — AppDelegate does. We hold a weak reference
    // via a setter called once at startup so the VM can push snapshots and commands
    // without needing to reach back through the app delegate at call sites.

    /// Set once by the app entry point after AppDelegate is ready.
    @ObservationIgnored var macSideStateExporter: MacSideStateExporter?

    /// Notification observers for bridge wiring. Retained so they're cancelled on deinit.
    @ObservationIgnored private var bridgeObservers: [Any] = []

    // MARK: - Published State

    /// Per-provider state (connection, usage, errors)
    private(set) var providerStates: [ProviderId: ProviderState] = [:]

    /// Currently selected tab
    var selectedTab: ProviderId? {
        didSet { SettingsService.selectedTab = selectedTab }
    }

    /// Providers pinned to show individual rings in menu bar
    var pinnedProviders: Set<ProviderId> = [] {
        didSet { SettingsService.pinnedProviders = pinnedProviders }
    }

    /// Custom provider display order
    var providerOrder: [ProviderId] = [] {
        didSet {
            SettingsService.providerOrder = providerOrder
            // An order adopted from the extension must not be stamped "now" and
            // echoed back as if the user had just made it.
            if !isApplyingRemoteOrder { SettingsService.recordProviderOrderChange() }
        }
    }
    @ObservationIgnored private var isApplyingRemoteOrder = false

    /// Providers hidden from the tab bar
    var hiddenProviders: Set<ProviderId> = [] {
        didSet { SettingsService.hiddenProviders = hiddenProviders }
    }

    /// Whether onboarding has been completed
    private(set) var hasCompletedOnboarding: Bool

    /// Navigation state
    var showSettings = false
    var showAIConnections = false
    var showAbout = false
    var showHowItWorks = false
    var showNotifications = false
    var showTextSize = false
    var showColor = false

    // MARK: - Demo Mode

    /// When `true`, the VM serves fixture data instead of polling live APIs.
    /// Backed by UserDefaults so it persists across launches (useful for continuous
    /// review sessions). Only settable when `BuildInfo.showsDebugTools` is true —
    /// stable release builds can never activate demo mode.
    var demoModeEnabled: Bool = false {
        didSet {
            guard BuildInfo.showsDebugTools else {
                // Safety net: silently revert if somehow called in a stable build.
                demoModeEnabled = false
                return
            }
            AppDefaults.store.set(demoModeEnabled, forKey: DemoModeService.userDefaultsKey)
            if demoModeEnabled {
                applyDemoData(snapshots: DemoData.allSnapshots)
            } else {
                leaveDemoMode()
            }
        }
    }

    // MARK: - Simulate signed out

    /// Debug-only: services Tokenomics currently treats as signed out (see
    /// `SimulatedSignOut`), so connect flows can be tested without really signing out.
    /// Deliberately NOT persisted: a remembered debug flag once left a beta silently
    /// showing fake data, so this always starts empty on launch.
    private(set) var simulatedSignedOut: Set<ProviderId> = []
    /// Serializes switch changes so a quick on → off can't apply out of order.
    private var simulationChange: Task<Void, Never>?

    /// Turns "Simulate signed out" on or off for one service. Ignored without debug tools.
    func setSimulatedSignOut(_ enabled: Bool, for id: ProviderId) {
        guard BuildInfo.showsDebugTools, SimulatedSignOut.supported.contains(id) else { return }
        guard enabled != simulatedSignedOut.contains(id) else { return }
        if enabled { simulatedSignedOut.insert(id) } else { simulatedSignedOut.remove(id) }
        let previous = simulationChange
        simulationChange = Task {
            await previous?.value
            await applySimulatedSignOut(enabled, for: id)
        }
    }

    /// Applies the switch, then updates the provider straight away so the popover and
    /// AI Connections don't wait for the next poll.
    private func applySimulatedSignOut(_ enabled: Bool, for id: ProviderId) async {
        guard let provider = providers[id] else { return }
        let real = (provider as? SimulatedSignOutProvider)?.base ?? provider
        if enabled {
            // Every fetch already running started before the switch, so none of them
            // may land afterwards and show the service connected again (see below).
            let generation = beginFetch(id)
            let isWeb = WebCompanionProvider.webOnlyPools.contains(id)
            // Switch on straight away, before any await, so a poll during the checks
            // below is already gated. Provisional until the real install state is known.
            guard SimulatedSignOut.shared.set(isWeb ? .notInstalled : .installedNoAuth, for: id) else { return }
            // Claude's sign-in is also read outside the provider (Allow Access, the
            // onboarding permissions step), so its shared credential store is gated too.
            if id == .claude { await ClaudeCredentialStore.shared.setSimulatesSignedOut(true) }
            // The unwrapped provider still answers for real: it tells "installed" from
            // "not installed". Web services need no probe.
            let realState: ProviderConnectionState = isWeb ? .notInstalled : await real.checkConnection()
            let verdict = SimulatedSignOut.signedOutState(for: id, real: realState)
            SimulatedSignOut.shared.set(verdict, for: id)
            // Live state only: saved credentials and cached files on disk are left alone.
            let existing = providerStates[id] ?? .empty
            providerStates[id] = ProviderState(
                connection: verdict,
                usage: nil,
                error: nil,
                lastSynced: existing.lastSynced,
                isLoading: false
            )
            // Marks every fetch started before the switch as superseded. A fetch started
            // during the awaits above was already gated, so keep the newer mark if any.
            newestFetchApplied[id] = max(newestFetchApplied[id] ?? 0, generation)
            clearExportedSnapshotIfNotShown(id)
            pushToWidgets()
        } else {
            SimulatedSignOut.shared.set(nil, for: id)
            if id == .claude { await ClaudeCredentialStore.shared.setSimulatesSignedOut(false) }
            // Like the user having just signed in: a not-connected provider is
            // re-checked, and reconnecting fetches fresh numbers.
            await fetchProvider(id)
        }
    }

    // MARK: - Providers

    /// Native providers read the Mac's own credentials; web-only pools are fed by the
    /// browser extension over the bridge (`WebCompanionProvider`). Claude stays native-only:
    /// see `WebCompanionProvider.webOnlyPools`.
    private let providers: [ProviderId: any UsageProvider]

    private static func liveProviders() -> [ProviderId: any UsageProvider] {
        var all: [ProviderId: any UsageProvider] = [
            // Wrapped so the debug "Simulate signed out" switch is honored (no-op otherwise).
            .claude: SimulatedSignOutProvider.wrapping(ClaudeProvider()),
            .copilot: SimulatedSignOutProvider.wrapping(CopilotProvider()),
            .cursor: SimulatedSignOutProvider.wrapping(CursorProvider()),
            .grokBot: SimulatedSignOutProvider.wrapping(GrokBotProvider()),
            .codex: SimulatedSignOutProvider.wrapping(CodexProvider()),
            .gemini: SimulatedSignOutProvider.wrapping(GeminiProvider()),
            .elevenlabs: ElevenLabsProvider(),
            .runway: RunwayProvider(),
            .stableDiffusion: StableDiffusionProvider()
        ]
        for id in WebCompanionProvider.webOnlyPools {
            all[id] = SimulatedSignOutProvider.wrapping(WebCompanionProvider(id: id))
        }
        return all
    }

    private let pollingService = PollingService()
    @ObservationIgnored private var activityMonitor: ActivityMonitor?
    @ObservationIgnored private var systemEventMonitor: SystemEventMonitor?

    /// Polling is gated behind onboarding completion so first-launch users don't
    /// hit keychain / cross-app TCC prompts before the guided flow can explain
    /// them. Flipped true the first time `startPolling()` actually runs.
    @ObservationIgnored private var pollingStarted = false
    /// Set once an uninstall starts (`shutDownForUninstall`); polling never restarts after.
    @ObservationIgnored private(set) var isShutDownForUninstall = false
    let notificationService = NotificationService()

    @ObservationIgnored private var isDetecting = false

    // MARK: - Computed Properties

    /// Providers that are connected (have usage data or are connected)
    var connectedProviders: [ProviderId] {
        orderedProviders.filter { id in
            guard let state = providerStates[id] else { return false }
            return state.connection.isConnected
        }
    }

    /// Providers that are at least installed (not .notInstalled)
    var installedProviders: [ProviderId] {
        orderedProviders.filter { id in
            guard let state = providerStates[id] else { return false }
            return state.connection != .notInstalled
        }
    }

    /// Providers detected on the machine but not yet added to Tokenomics
    /// (installed, no auth). Drives the non-blocking "we found X" nudge banner
    /// shown atop the usage view once at least one provider is connected.
    var detectedNotConnected: [ProviderId] {
        Self.detectedNotConnectedProviders(
            connections: providerStates.mapValues { $0.connection },
            order: orderedProviders
        )
    }

    /// Pure helper for `detectedNotConnected`: providers in the `.installedNoAuth`
    /// state, in the given order. Detected on disk but never connected to us.
    /// Static so it can be unit-tested without a live view model.
    static func detectedNotConnectedProviders(
        connections: [ProviderId: ProviderConnectionState],
        order: [ProviderId]
    ) -> [ProviderId] {
        order.filter { id in
            if case .installedNoAuth = connections[id] { return true }
            return false
        }
    }

    /// Pure helper: whether the non-blocking detection nudge should show. It's a
    /// nudge, not a wall — only once something is already connected (so we never
    /// cover the empty-state takeover), only when there's something to add, and
    /// not after the user dismissed it this session.
    static func showsDetectionNudge(
        dismissed: Bool,
        connectedCount: Int,
        detectedCount: Int
    ) -> Bool {
        !dismissed && connectedCount > 0 && detectedCount > 0
    }

    /// All providers in display order (custom order with fallback to enum order)
    var orderedProviders: [ProviderId] {
        ProviderOrderSync.effectiveOrder(stored: providerOrder)
    }

    /// Providers to show as tabs (connected, not hidden, in custom order)
    var visibleProviders: [ProviderId] {
        orderedProviders.filter { id in
            guard !hiddenProviders.contains(id) else { return false }
            guard let state = providerStates[id] else { return false }
            switch state.connection {
            case .connected, .authExpired, .needsKeychainAccess, .unavailable:
                return true
            case .notInstalled, .installedNoAuth:
                return false
            }
        }
    }

    /// Whether we need tabs (more than one visible provider)
    var showTabs: Bool {
        visibleProviders.count > 1
    }

    // MARK: - Brand-level accessors (Phase 5.6 foundation)
    //
    // These helpers group `visibleProviders` by `BrandId` for the brand-aware
    // popover / widget / Pin Tracker surfaces. They live alongside the
    // existing per-ProviderId accessors — both shapes are exposed so the new
    // rendering paths can opt in behind `FeatureFlags.brandAggregation` while
    // the legacy paths keep working unchanged.

    /// Brands that have at least one visible provider, in the order their
    /// first-visible provider appears. Stable for tab ordering.
    var enabledBrands: [BrandId] {
        Self.brandList(from: visibleProviders)
    }

    /// Returns the visible `ProviderState`s for the given brand's pools, in
    /// the same order they appear in `visibleProviders`. Multi-pool brands
    /// return 2+ states; single-pool brands return 1 (or 0 if the brand has
    /// no visible providers).
    func pools(for brand: BrandId) -> [ProviderState] {
        Self.providers(in: brand, from: visibleProviders)
            .compactMap { providerStates[$0] }
    }

    /// Returns `(ProviderId, ProviderState)` pairs for the given brand's visible pools,
    /// ordered by `visibleProviders`. The tab body needs both the id (for routing
    /// Gemini plan setup, auth-expired labels, etc.) and the state.
    func poolPairs(for brand: BrandId) -> [(ProviderId, ProviderState)] {
        Self.providers(in: brand, from: visibleProviders)
            .compactMap { id in
                providerStates[id].map { (id, $0) }
            }
    }

    /// Pure helper: collapses a provider list into the unique brands that
    /// own them, preserving the order each brand first appears. Separated
    /// from `enabledBrands` so it can be exercised in tests without standing
    /// up a full view model (whose `providerStates` is private-set).
    static func brandList(from providers: [ProviderId]) -> [BrandId] {
        var seen = Set<BrandId>()
        var result: [BrandId] = []
        for providerId in providers {
            let brand = providerId.brand
            if seen.insert(brand).inserted {
                result.append(brand)
            }
        }
        return result
    }

    /// Pure helper: filters a provider list to those owned by the given brand,
    /// preserving order. Companion to `brandList(from:)`.
    static func providers(in brand: BrandId, from providers: [ProviderId]) -> [ProviderId] {
        providers.filter { $0.brand == brand }
    }

    /// State for the currently selected provider
    var currentProviderState: ProviderState? {
        guard let tab = selectedTab else { return nil }
        return providerStates[tab]
    }

    /// Usage state for menu bar icon rendering
    var menuBarState: UsageState {
        if visibleProviders.isEmpty {
            return Self.anyUnhiddenProviderHasAuth(providerStates, hidden: hiddenProviders)
                ? .error : .unauthenticated
        }

        // Use the worst (highest) utilization across connected providers
        guard let worstUsage = worstOfNUsage() else {
            // Every visible provider needs the user to act: that's an error, not
            // "loading" — otherwise the ring spins forever with no hint to open the popover.
            if visibleProviders.allSatisfy({ needsReauthorization(providerStates[$0]?.connection) }) {
                return .error
            }
            return .loading
        }
        return UsageState(utilization: worstUsage.shortWindow.utilization)
    }

    /// Whether a provider the user hasn't hidden has credentials. Hiding every
    /// provider is a choice (pausing tracking), so it gets the empty rings, not
    /// the red error triangle.
    nonisolated static func anyUnhiddenProviderHasAuth(
        _ states: [ProviderId: ProviderState],
        hidden: Set<ProviderId>
    ) -> Bool {
        states.contains { id, state in
            guard !hidden.contains(id) else { return false }
            switch state.connection {
            case .connected, .authExpired, .needsKeychainAccess:
                return true
            default:
                return false
            }
        }
    }

    /// The user has to act before this provider can show numbers again. Includes
    /// `.unavailable` (Gemini CLI with a personal Google login): otherwise a menu bar
    /// whose only provider is unavailable spins as "loading" forever (audit A2-2).
    private func needsReauthorization(_ connection: ProviderConnectionState?) -> Bool {
        switch connection {
        case .needsKeychainAccess, .authExpired, .unavailable: return true
        default: return false
        }
    }

    /// Why a provider can't be used, for the popover to show in place of its bars.
    /// Nil unless the provider is `.unavailable` (today: Gemini CLI signed in with a
    /// personal Google account, which Google no longer serves).
    func unavailableReason(for id: ProviderId) -> String? {
        if case .unavailable(let reason) = providerStates[id]?.connection { return reason }
        return nil
    }

    /// Menu bar data for Smart mode (worst-of-N), respects visibility settings
    func worstOfNUsage() -> ProviderUsageSnapshot? {
        visibleProviders
            .compactMap { providerStates[$0]?.usage }
            .max(by: { $0.shortWindow.utilization < $1.shortWindow.utilization })
    }

    /// Menu bar ring data for a specific provider.
    /// Returns nil when no usage is available. `sevenDay` and `sevenDayPace` are nil
    /// when the provider only exposes a single usage window.
    func menuBarRingData(for providerId: ProviderId) -> (fiveHour: Double, sevenDay: Double?, fiveHourPace: Double, sevenDayPace: Double?)? {
        guard let usage = providerStates[providerId]?.usage else { return nil }
        return (
            fiveHour: usage.shortWindow.utilization,
            sevenDay: usage.longWindow?.utilization,
            fiveHourPace: usage.shortWindow.pace,
            sevenDayPace: usage.longWindow?.pace
        )
    }

    /// Tooltip text for the menu bar — shows both windows per provider when available
    var menuBarTooltip: String {
        Self.menuBarTooltip(for: visibleProviders.compactMap { id in
            providerStates[id]?.usage.map { (id, $0) }
        })
    }

    /// Also the menu bar item's VoiceOver label, so each window is named by its
    /// own label (Copilot's are Chat / Completions, not "5hr" / "7day").
    nonisolated static func menuBarTooltip(for usages: [(ProviderId, ProviderUsageSnapshot)]) -> String {
        let parts = usages.map { id, usage -> String in
            if let longWindow = usage.longWindow {
                return "\(id.displayName): \(usage.shortWindow.label) \(Int(usage.shortWindow.utilization))% | \(longWindow.label) \(Int(longWindow.utilization))%"
            } else {
                return "\(id.displayName): \(Int(usage.shortWindow.utilization))%"
            }
        }
        guard !parts.isEmpty else { return "Tokenomics" }
        return parts.joined(separator: "\n")
    }

    /// Age of the numbers on screen, for the footer's "Updated …" line: the OLDEST
    /// reading among the selected tab's visible pools (all visible pools when nothing is
    /// selected). Taking the newest across every provider let a Codex file read every
    /// minute vouch for Claude numbers an hour old.
    var lastSynced: Date? {
        let visible = visibleProviders
        let onScreen = selectedTab.map { tab in visible.filter { $0.brand == tab.brand } } ?? []
        return Self.dataAge(of: (onScreen.isEmpty ? visible : onScreen).compactMap { providerStates[$0] })
    }

    /// Oldest `lastSynced` among states that are showing numbers. Pure for tests.
    nonisolated static func dataAge(of states: [ProviderState]) -> Date? {
        states.filter { $0.usage != nil }.compactMap(\.lastSynced).min()
    }

    /// One line for a pool whose last fetch failed while older numbers stay on screen,
    /// e.g. "Couldn't refresh · last read 40m ago". Nil when there's nothing to flag.
    /// The popover renders it under that pool (see `refreshProblemNote(for:now:)`).
    func refreshProblemNote(for id: ProviderId) -> String? {
        providerStates[id].flatMap { Self.refreshProblemNote(for: $0) }
    }

    nonisolated static func refreshProblemNote(for state: ProviderState, now: Date = Date()) -> String? {
        guard state.error != nil, state.usage != nil else { return nil }
        guard let synced = state.lastSynced else { return "Couldn't refresh" }
        return "Couldn't refresh · last read \(WebPoolFreshness.ageText(since: synced, now: now)) ago"
    }

    /// Whether any provider is currently loading
    var isLoading: Bool {
        providerStates.values.contains(where: \.isLoading)
    }

    /// Whether the current provider is rate-limited but showing cached data
    var isShowingStaleData: Bool {
        guard let tab = selectedTab,
              let state = providerStates[tab] else { return false }
        if case .rateLimited = state.error {
            return state.usage != nil
        }
        return false
    }

    /// Plan label for the current tab
    var planLabel: String {
        currentProviderState?.usage?.planLabel ?? "—"
    }

    /// Whether we have at least one authenticated provider
    var isAuthenticated: Bool {
        !connectedProviders.isEmpty
    }

    // MARK: - Init

    /// `providers` is a test seam (stub providers); nil means the real ones.
    init(providers: [ProviderId: any UsageProvider]? = nil) {
        self.providers = providers ?? Self.liveProviders()
        self.hasCompletedOnboarding = SettingsService.hasCompletedOnboarding
        self.pinnedProviders = SettingsService.pinnedProviders
        // Loading the saved order isn't a user reorder: don't stamp it "now", or every
        // launch would override an order the user set in the extension meanwhile.
        self.isApplyingRemoteOrder = true
        self.providerOrder = SettingsService.providerOrder
        self.isApplyingRemoteOrder = false
        self.hiddenProviders = SettingsService.hiddenProviders
        self.selectedTab = SettingsService.selectedTab

        let hasAnyCached = seedStatesFromCache()

        // Migration: pre-onboarding-flow versions never set hasCompletedOnboarding.
        // Treat any user with cached usage as already onboarded so the upgrade
        // doesn't shove them through Welcome on launch.
        if !self.hasCompletedOnboarding && hasAnyCached {
            self.hasCompletedOnboarding = true
            SettingsService.hasCompletedOnboarding = true
        }

        // Restore demo mode from UserDefaults — only honoured in debug/beta builds.
        if BuildInfo.showsDebugTools {
            let saved = AppDefaults.store.bool(forKey: DemoModeService.userDefaultsKey)
            if saved {
                self.demoModeEnabled = true
                applyDemoData(snapshots: DemoData.allSnapshots)
            }
        }
    }

    /// Replaces every provider state with its cached last reading, so numbers show at
    /// once at launch. Cached providers start as connected under their cached plan:
    /// seeding them `.notInstalled` hid them (empty rings, "Connect a Provider") until
    /// each one's detection returned, a minute or more behind a captive portal (audit
    /// M3-5). Detection corrects any that are no longer connected moments later.
    /// Returns whether anything was cached.
    @discardableResult
    private func seedStatesFromCache() -> Bool {
        providerStates = [:]
        for id in ProviderId.allCases {
            guard let cached = SettingsService.cachedUsage(for: id) else { continue }
            providerStates[id] = ProviderState(
                connection: .connected(plan: cached.snapshot.planLabel),
                usage: cached.snapshot,
                error: nil,
                lastSynced: cached.cachedAt,
                isLoading: false
            )
        }
        // Yesterday's cached 95% must not come back if that window has since reset.
        clearPassedResets()
        return !providerStates.isEmpty
    }

    // MARK: - Lifecycle

    func startPolling() {
        // Demo mode bypasses all live polling — fixture data is already in providerStates.
        // Observers still go in so the widget ↻ and Spotlight's Refresh work in demos.
        guard !demoModeEnabled else {
            registerBridgeObservers()
            return
        }

        // Don't run detection until the user has been through onboarding. The
        // guided flow's PermissionsStep is responsible for triggering the
        // keychain / cross-app prompts at a known UI moment; running
        // detectProviders() here would race the window and fire prompts blind.
        guard hasCompletedOnboarding else { return }

        // Idempotent: callers (MenuBarLabel.onAppear and completeOnboarding)
        // can both invoke this without spinning up duplicate polling loops.
        guard !pollingStarted, !isShutDownForUninstall else { return }
        pollingStarted = true

        // Wire bridge notification observers once polling starts. This is the
        // earliest point where the app delegate's services are fully initialized.
        registerBridgeObservers()

        Task {
            // Initial detection
            await detectProviders()

            // Set initial tab if needed
            if selectedTab == nil || !visibleProviders.contains(selectedTab ?? .claude) {
                selectedTab = visibleProviders.first ?? .claude
            }

            // Register each provider's poll interval
            for (id, provider) in providerPairs {
                let interval = await provider.pollInterval
                await pollingService.registerProvider(id, interval: interval)
            }

            // Start per-provider polling loop
            await pollingService.start { [weak self] providerId in
                await self?.fetchProvider(providerId)
            }

            // Watch the tools' folders for activity to sleep/wake polling
            startActivityMonitor()
            startSystemEventMonitor()
        }
    }

    /// Registers NotificationCenter observers that wire the bridge layer into
    /// the VM without creating a retain cycle. Idempotent: demo mode registers them
    /// on every menu-bar appear, and again when live polling starts after demo.
    private func registerBridgeObservers() {
        guard bridgeObservers.isEmpty else { return }
        // Extension requests a native re-poll → treat it the same as a user tapping Refresh.
        let refreshObserver = NotificationCenter.default.addObserver(
            forName: .tokenomicsBridgeRefreshRequested,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            // queue: .main guarantees we're on the main thread; tell the compiler.
            MainActor.assumeIsolated { self?.refresh() }
        }

        // SettingsService.setVisibility was called → propagate to MacSideStateExporter.
        let visibilityObserver = NotificationCenter.default.addObserver(
            forName: .tokenomicsProviderVisibilityChanged,
            object: nil,
            queue: .main
        ) { [weak self] note in
            guard let providerIdRaw = note.object as? String,
                  let setting = note.userInfo?["setting"] as? ProviderVisibilitySetting else { return }
            MainActor.assumeIsolated {
                guard let exporter = self?.macSideStateExporter else { return }
                Task {
                    await exporter.setVisibility(setting, for: providerIdRaw)
                }
            }
        }

        // ext-side.json changed (FSEvents) → re-read the web pools right away so new numbers
        // show in about a second instead of waiting for the next poll. Local file read only:
        // no network, no native provider is touched.
        let extStateObserver = NotificationCenter.default.addObserver(
            forName: .tokenomicsExtSideStateChanged,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.applyExtensionProviderOrder()
                self.applyExtensionVisibility()
                Task { await self.refreshBridgeProviders() }
            }
        }

        // User reordered tabs → export it so the extension can follow.
        let orderObserver = NotificationCenter.default.addObserver(
            forName: .tokenomicsProviderOrderChanged,
            object: nil,
            queue: .main
        ) { [weak self] note in
            guard let setting = note.userInfo?["setting"] as? ProviderOrderSetting else { return }
            MainActor.assumeIsolated {
                guard let exporter = self?.macSideStateExporter else { return }
                Task { await exporter.setProviderOrder(setting) }
            }
        }

        bridgeObservers = [refreshObserver, visibilityObserver, extStateObserver, orderObserver]
        // The extension may have reordered, or switched sites on or off, while the app was closed.
        applyExtensionProviderOrder()
        applyExtensionVisibility()
    }

    private func startActivityMonitor() {
        activityMonitor = ActivityMonitor { [weak self] in
            guard let self else { return }
            Task {
                await self.pollingService.noteActivity()
            }
        }
        activityMonitor?.start()
    }

    /// Sleep/wake and network changes (audit A2-5). Waking counts as activity, so polling
    /// isn't stuck at the idle cadence; when the network comes back, providers whose
    /// last fetch failed are retried and not-connected ones re-checked straight away.
    private func startSystemEventMonitor() {
        let monitor = SystemEventMonitor(
            onWake: { [weak self] in
                guard let self else { return }
                Task { await self.pollingService.noteActivity() }
            },
            onNetworkRestored: { [weak self] in
                guard let self else { return }
                self.redetectProviders()
                self.retryFailedProviders()
            }
        )
        monitor.start()
        systemEventMonitor = monitor
    }

    /// Connected providers whose last fetch failed: the ones worth retrying once the
    /// network is back. Pure for tests.
    nonisolated static func providersToRetry(_ states: [ProviderId: ProviderState]) -> [ProviderId] {
        states.filter { $0.value.connection.isConnected && $0.value.error != nil }
            .map(\.key)
            .sorted { $0.rawValue < $1.rawValue }
    }

    private func retryFailedProviders() {
        guard !demoModeEnabled, pollingStarted else { return }
        let ids = Self.providersToRetry(providerStates)
        guard !ids.isEmpty else { return }
        Task {
            await withTaskGroup(of: Void.self) { group in
                for id in ids {
                    await pollingService.markFetched(id)
                    group.addTask { await self.fetchProvider(id) }
                }
            }
        }
    }

    /// The uninstall deletes the widget data and the bridge files this app writes, so
    /// stop what writes them again: polling (whose results export and push widgets),
    /// the activity and network monitors that wake it, and widget writes from any
    /// fetch still finishing. Permanent: the app quits at the end of the uninstall.
    func shutDownForUninstall() async {
        isShutDownForUninstall = true
        activityMonitor?.stop()
        activityMonitor = nil
        systemEventMonitor?.stop()
        systemEventMonitor = nil
        await pollingService.stop()
    }

    func stopPolling() {
        activityMonitor?.stop()
        activityMonitor = nil
        systemEventMonitor?.stop()
        systemEventMonitor = nil
        Task { await pollingService.stop() }
    }

    /// Called when the popover opens: refreshes providers whose data is older than
    /// their poll interval, so idle-mode (slow) polling never shows stale numbers.
    func refreshStaleProviders() {
        guard !demoModeEnabled, pollingStarted else { return }
        Task {
            // Side by side, so one slow provider doesn't hold up the rest of the popover.
            await withTaskGroup(of: Void.self) { group in
                for id in await pollingService.claimStaleProviders() {
                    group.addTask { await self.fetchProvider(id) }
                }
            }
        }
    }

    /// Bumped on every manual refresh (button or ⌘R) so the popover can replay
    /// its motion — refresh-button spin, bars/pace/% build-in — even when the
    /// fetched numbers come back unchanged.
    private(set) var refreshCount = 0

    func refresh() {
        refreshCount += 1
        // In demo mode, re-apply fixture data so the UI updates (e.g. after slam).
        guard !demoModeEnabled else {
            applyDemoData(snapshots: DemoData.allSnapshots)
            return
        }
        // Manual fallback for sync: pick up any order the extension saved.
        applyExtensionProviderOrder()
        Task {
            // Manual refresh counts as activity — resets idle timer
            await pollingService.noteActivity()
            // Fetch all providers and reset their poll timers
            for (id, _) in providerPairs {
                await pollingService.markFetched(id)
            }
            await fetchAllProviders()

            // Tell the extension to re-poll its web-fetched providers on its
            // next heartbeat (~60s). Fire-and-forget — native refresh is already done.
            if let exporter = macSideStateExporter {
                await exporter.enqueueCommand(BridgeCommand(kind: "refreshWebProviders", issuedAt: Date()))
            }
        }
    }

    func completeOnboarding() {
        hasCompletedOnboarding = true
        SettingsService.hasCompletedOnboarding = true

        // Auto-select first connected provider
        if selectedTab == nil {
            selectedTab = visibleProviders.first ?? .claude
        }

        // Polling was gated behind onboarding — kick it off now that the user
        // has consented via the PermissionsStep. No-op if already running.
        startPolling()
    }

    // MARK: - Provider Pin Management

    func togglePin(for provider: ProviderId) {
        if pinnedProviders.contains(provider) {
            // Unpin → back to smart mode
            pinnedProviders.removeAll()
        } else {
            // Pin this one exclusively (radio behavior)
            pinnedProviders = [provider]
        }
    }

    func isPinned(_ provider: ProviderId) -> Bool {
        pinnedProviders.contains(provider)
    }

    var isSmartMode: Bool {
        pinnedProviders.isEmpty
    }

    func setSmartMode() {
        pinnedProviders.removeAll()
    }

    // MARK: - Provider Visibility

    func isHidden(_ provider: ProviderId) -> Bool {
        hiddenProviders.contains(provider)
    }

    func toggleVisibility(for provider: ProviderId) {
        let hide = !hiddenProviders.contains(provider)
        setHidden(hide, for: provider)
        // Stamp it "now" and export it, so the extension follows.
        SettingsService.setVisibility(!hide, for: provider)
    }

    /// Adopts the extension's on/off settings that are newer than ours (same rule as the
    /// tab order). Each adopted setting keeps the extension's timestamp, so the exporter's
    /// echo carries the same stamp and the extension ignores it — no ping-pong.
    func applyExtensionVisibility() {
        // Hides made before this sync existed have no stamp; give them one first so an
        // older extension setting can't undo them.
        SettingsService.seedVisibilityStampsIfNeeded()
        guard let remote = WebCompanionService.readStateFromAppGroup()?.providerVisibility,
              !remote.isEmpty else { return }
        let changes = ProviderVisibilitySync.incomingChanges(
            remote: remote,
            local: SettingsService.providerVisibility
        )
        for change in changes {
            setHidden(!change.setting.enabled, for: change.id)
            SettingsService.storeVisibility(change.setting, for: change.id)
            if let exporter = macSideStateExporter {
                Task { await exporter.setVisibility(change.setting, for: change.id.rawValue) }
            }
        }
    }

    private func setHidden(_ hide: Bool, for provider: ProviderId) {
        if hide {
            hiddenProviders.insert(provider)
            clearExportedSnapshotIfNotShown(provider)
        } else {
            hiddenProviders.remove(provider)
        }
        // If we hid a pinned provider, revert to smart mode
        if pinnedProviders.contains(provider) && hiddenProviders.contains(provider) {
            pinnedProviders.removeAll()
        }
        // If we hid the selected tab, move to another
        if let tab = selectedTab, hiddenProviders.contains(tab) {
            selectedTab = visibleProviders.first
        }
        // Widgets follow at once (written only if the visible set changed them).
        pushToWidgets()
    }

    /// Adopts the extension's tab order if it is newer than ours. Non-matches are skipped
    /// (see `ProviderOrderSync.applyIncomingOrder`). The adopted order keeps the
    /// extension's timestamp, so the exporter's echo carries the same stamp and the
    /// extension ignores it — no ping-pong.
    func applyExtensionProviderOrder() {
        guard let remote = WebCompanionService.readStateFromAppGroup()?.providerOrder,
              remote.lastChangedAt > (SettingsService.providerOrderChangedAt ?? Date(timeIntervalSince1970: 0))
        else { return }

        let applied = ProviderOrderSync
            .applyIncomingOrder(remote.order, to: orderedProviders.map(\.rawValue))
            .compactMap { ProviderId(rawValue: $0) }
        // One tab per brand here, so keep a brand's pools together; the brand sits
        // where its first pool landed (the extension already sends them adjacent).
        var merged: [ProviderId] = []
        for id in applied where !merged.contains(id) {
            merged.append(contentsOf: applied.filter { $0.brand == id.brand })
        }
        isApplyingRemoteOrder = true
        providerOrder = merged
        isApplyingRemoteOrder = false
        SettingsService.providerOrderChangedAt = remote.lastChangedAt

        if let exporter = macSideStateExporter {
            let adopted = SettingsService.providerOrderSetting
            Task { await exporter.setProviderOrder(adopted) }
        }
    }

    func swapProviders(_ from: ProviderId, _ to: ProviderId) {
        var order = orderedProviders
        guard let fromIndex = order.firstIndex(of: from),
              let toIndex = order.firstIndex(of: to) else { return }
        order.swapAt(fromIndex, toIndex)
        providerOrder = order
    }

    /// `toIndex` is a position among the visible tabs (what the tab bar sees),
    /// not in `orderedProviders`, which also holds hidden and unconnected ids.
    func moveProvider(_ provider: ProviderId, toIndex: Int) {
        guard let newOrder = Self.reorderedProviderOrder(
            moving: provider,
            toVisibleIndex: toIndex,
            visible: visibleProviders,
            order: orderedProviders
        ) else { return }
        providerOrder = newOrder
    }

    /// Pure helper for `moveProvider`: moves `provider` so that, among the
    /// visible ids, it lands at `toIndex`. It goes just before the visible tab
    /// it's dropped on when moving left, just after it when moving right, so the
    /// ids in between (hidden ones included) keep their places. Nil for no-ops.
    static func reorderedProviderOrder(
        moving provider: ProviderId,
        toVisibleIndex toIndex: Int,
        visible: [ProviderId],
        order: [ProviderId]
    ) -> [ProviderId]? {
        guard let fromVisible = visible.firstIndex(of: provider),
              fromVisible != toIndex,
              visible.indices.contains(toIndex) else { return nil }
        let target = visible[toIndex]
        var newOrder = order
        guard let fromIndex = newOrder.firstIndex(of: provider) else { return nil }
        newOrder.remove(at: fromIndex)
        guard let targetIndex = newOrder.firstIndex(of: target) else { return nil }
        newOrder.insert(provider, at: toIndex > fromVisible ? targetIndex + 1 : targetIndex)
        return newOrder
    }

    /// Group by Company was switched: rewrite the widget file, which carries the
    /// layout flag. A full refresh here used to poll every provider just to redraw.
    func groupingDidChange() {
        pushToWidgets()
    }

    /// Reorders brand tabs (brand-aggregation popover) by moving a brand's whole
    /// pool block to a new position among the visible brand tabs.
    ///
    /// Brand order is *derived* from `providerOrder` (via `enabledBrands`), so
    /// there's no separate brand-order store: we rebuild `providerOrder` with the
    /// brand's providers relocated as a contiguous block. Hidden providers keep
    /// their relative order at the tail.
    func moveBrand(_ brand: BrandId, toIndex: Int) {
        guard let newOrder = Self.reorderedProviderOrder(
            movingBrand: brand,
            toVisibleIndex: toIndex,
            visibleBrands: enabledBrands,
            order: orderedProviders
        ) else { return }
        providerOrder = newOrder
    }

    /// Pure helper for `moveBrand`: produces a new provider order with `brand`
    /// moved to `toIndex` within the visible brand sequence, rebuilt as
    /// brand-contiguous blocks. Returns nil for no-ops / invalid indices.
    ///
    /// Separated as a static so it can be unit-tested without a live view model.
    static func reorderedProviderOrder(
        movingBrand brand: BrandId,
        toVisibleIndex toIndex: Int,
        visibleBrands: [BrandId],
        order: [ProviderId]
    ) -> [ProviderId]? {
        var seq = visibleBrands
        guard let fromIndex = seq.firstIndex(of: brand),
              fromIndex != toIndex,
              seq.indices.contains(toIndex) else { return nil }
        let moved = seq.remove(at: fromIndex)
        seq.insert(moved, at: toIndex)

        // Full brand order: reordered visible brands first, then any brands not
        // visible (hidden) in their existing relative order.
        let existingBrandOrder = brandList(from: order)
        let tail = existingBrandOrder.filter { !seq.contains($0) }
        let fullBrandOrder = seq + tail

        // Rebuild provider order as brand-contiguous blocks, preserving each
        // brand's internal provider order.
        var newOrder: [ProviderId] = []
        for b in fullBrandOrder {
            newOrder.append(contentsOf: order.filter { $0.brand == b })
        }
        // Safety net: append any provider somehow not yet emitted.
        for id in order where !newOrder.contains(id) {
            newOrder.append(id)
        }
        return newOrder
    }

    // MARK: - Popover Lifecycle

    /// Selects the most contextually relevant tab when the popover opens.
    /// Priority: pinned provider → worst-of-N (smart mode) → last selected tab.
    func selectContextualTab() {
        // A clicked notification names its provider — open on that tab.
        if let requested = NotificationTabRequest.pending {
            NotificationTabRequest.pending = nil
            if visibleProviders.contains(requested) {
                selectedTab = requested
                return
            }
        }
        if let pinned = pinnedProviders.first, visibleProviders.contains(pinned) {
            selectedTab = pinned
        } else if pinnedProviders.isEmpty, let worst = worstOfNUsage(),
                  let worstId = visibleProviders.first(where: { providerStates[$0]?.usage?.shortWindow.utilization == worst.shortWindow.utilization }) {
            selectedTab = worstId
        }
        // Otherwise keep the persisted selectedTab as-is
    }

    /// Resets navigation to the home/usage view.
    func resetNavigation() {
        showSettings = false
        showAIConnections = false
        showAbout = false
        showHowItWorks = false
        showNotifications = false
        showTextSize = false
        showColor = false
    }

    // MARK: - Private

    /// Stable iteration order so detection/fetching is deterministic
    private var providerPairs: [(ProviderId, any UsageProvider)] {
        ProviderId.allCases.compactMap { id in
            providers[id].map { (id, $0) }
        }
    }

    /// Checks every provider side by side and applies each result as it arrives, so
    /// one slow network check doesn't hold the others back.
    func detectProviders() async {
        for id in ProviderId.allCases where providers[id] == nil {
            // Placeholder provider — no API implementation yet
            providerStates[id] = providerStates[id] ?? .empty
        }
        await withTaskGroup(of: (ProviderId, ProviderConnectionState).self) { group in
            for (id, provider) in providerPairs {
                group.addTask { (id, await provider.checkConnection()) }
            }
            for await (id, connection) in group {
                let existing = providerStates[id] ?? .empty
                providerStates[id] = ProviderState(
                    connection: connection,
                    usage: usageToKeep(existing.usage, for: connection),
                    error: existing.error,
                    lastSynced: existing.lastSynced,
                    isLoading: false
                )
                clearExportedSnapshotIfNotShown(id)
            }
        }
        hasDetected = true
    }

    /// Re-checks non-connected providers (called when popover opens or after connecting a
    /// provider), plus connected API-key providers whose key has been deleted — a
    /// Disconnect, which must take effect at once rather than at the next 10-minute poll.
    func redetectProviders() {
        guard !isDetecting else { return }
        isDetecting = true
        Task {
            defer { isDetecting = false }
            for (id, provider) in providerPairs {
                let current = providerStates[id]?.connection ?? .notInstalled
                // Skip connected providers — no need to re-check — unless their key is gone.
                let keyRemoved = id.usesAPIKeyAuth && APIKeyService.read(for: id) == nil
                guard !current.isConnected || keyRemoved else { continue }

                let connection = await provider.checkConnection()
                if connection != current {
                    let existing = providerStates[id] ?? .empty
                    // A deleted key's numbers belong to no one now.
                    let usage = keyRemoved ? nil : usageToKeep(existing.usage, for: connection)
                    providerStates[id] = ProviderState(
                        connection: connection,
                        usage: usage,
                        error: existing.error,
                        lastSynced: existing.lastSynced,
                        isLoading: false
                    )
                    clearExportedSnapshotIfNotShown(id)
                    // Re-login found on popover open: show numbers now, not at the next poll.
                    if connection.isConnected, usage == nil {
                        await fetchProvider(id)
                    }
                }
            }

            // Update selected tab if needed
            if selectedTab == nil || !visibleProviders.contains(selectedTab ?? .claude) {
                selectedTab = visibleProviders.first ?? .claude
            }
        }
    }

    // MARK: - Disconnect

    /// Settings → AI Connections "Disconnect": deletes the stored credential (an API key,
    /// or Copilot's legacy PAT) and updates the provider's state immediately.
    func disconnect(_ id: ProviderId) async {
        if id.usesAPIKeyAuth {
            APIKeyService.delete(for: id)
        } else if id == .copilot {
            CopilotKeychainService.deletePAT()
        }
        await rederiveAfterCredentialRemoved(id)
    }

    /// Re-checks a provider whose credential was just removed. Old numbers are dropped and
    /// stop being exported; a provider still signed in another way (Copilot via `gh`)
    /// stays connected and is re-fetched. Internal so tests can skip the Keychain delete.
    func rederiveAfterCredentialRemoved(_ id: ProviderId) async {
        guard let provider = providers[id] else { return }
        let connection = await provider.checkConnection()
        providerStates[id] = ProviderState(
            connection: connection,
            usage: nil,
            error: nil,
            lastSynced: nil,
            isLoading: false
        )
        if let exporter = macSideStateExporter {
            await exporter.clearNativeSnapshot(provider: id.rawValue)
        }
        if connection.isConnected {
            await fetchProvider(id)
        } else {
            pushToWidgets()
        }
    }

    /// Probes the given providers' *real* connection status and returns those
    /// that are fully connected. Each probe runs `checkConnection()`, which
    /// validates credentials live (hitting the provider API for Claude / Cursor /
    /// Copilot) — so a returned id is genuinely connected, never just "a creds
    /// file exists". Connected results are written into `providerStates` so the
    /// running app reflects them immediately once polling starts.
    ///
    /// Used by the onboarding auto-connect step to check off providers that are
    /// already installed + signed in, with zero user interaction. Probes run
    /// concurrently so a handful of network validations resolve in parallel.
    @MainActor
    func probeAutoConnectable(_ ids: [ProviderId]) async -> Set<ProviderId> {
        let pairs = ids.compactMap { id in providers[id].map { (id, $0) } }
        guard !pairs.isEmpty else { return [] }

        let results = await withTaskGroup(of: (ProviderId, ProviderConnectionState).self) { group in
            for (id, provider) in pairs {
                group.addTask { (id, await provider.checkConnection()) }
            }
            var acc: [(ProviderId, ProviderConnectionState)] = []
            for await result in group { acc.append(result) }
            return acc
        }

        var connected: Set<ProviderId> = []
        for (id, connection) in results where connection.isConnected {
            connected.insert(id)
            let existing = providerStates[id] ?? .empty
            providerStates[id] = ProviderState(
                connection: connection,
                usage: existing.usage,
                error: existing.error,
                lastSynced: existing.lastSynced,
                isLoading: false
            )
        }
        return connected
    }

    /// User-initiated recovery from `.needsKeychainAccess`: the one place a macOS
    /// keychain dialog may appear. On success the token is cached app-wide, so even a
    /// one-time "Allow" works until the API next rejects it.
    ///
    /// Returns whether Claude is connected afterwards (the popover uses it to explain a denial).
    @MainActor
    @discardableResult
    func requestClaudeKeychainAccess() async -> Bool {
        guard let provider = providers[.claude] else { return false }
        let existing = providerStates[.claude] ?? .empty
        switch await ClaudeCredentialStore.shared.requestAccess() {
        case .found:
            // Mark connected and let fetchProvider make the ONE usage call —
            // checkConnection() would add a second validation fetch against the
            // 3-minute rate-limit floor. fetchSingleProvider maps any failure
            // (expired, keychain, network) back onto the right state.
            let plan = SettingsService.cachedUsage(for: .claude)?.snapshot.planLabel ?? ""
            providerStates[.claude] = ProviderState(
                connection: .connected(plan: plan),
                usage: existing.usage,
                error: nil,
                lastSynced: existing.lastSynced,
                isLoading: false
            )
            await fetchProvider(.claude)
        case .notFound, .needsAuthorization, .staleToken:
            // No network involved: checkConnection() has no token to validate.
            let connection = await provider.checkConnection()
            providerStates[.claude] = ProviderState(
                connection: connection,
                usage: usageToKeep(existing.usage, for: connection),
                error: nil,
                lastSynced: existing.lastSynced,
                isLoading: false
            )
            clearExportedSnapshotIfNotShown(.claude)
        }
        return providerStates[.claude]?.connection.isConnected == true
    }

    // MARK: - Passed resets

    /// Usage as it may be shown: windows whose reset has passed are emptied, so a fetch
    /// that keeps failing (429 backoff, offline, 5xx) can't hold a reset window at its
    /// old number. `CodexProvider.window(_:now:)` already does this for fresh reads.
    nonisolated static func usageClearingPassedResets(
        _ usage: ProviderUsageSnapshot?,
        for id: ProviderId,
        readAt: Date?,
        now: Date = Date()
    ) -> ProviderUsageSnapshot? {
        guard let usage, !id.resetsAtIsRunOutEstimate else { return usage }
        return usage.clearingPassedResets(now: now, readAt: readAt) ?? usage
    }

    /// Applies `usageClearingPassedResets` to every stored state. Runs before each fetch,
    /// so every surface (popover, menu bar, widgets) drops a reset window within a poll
    /// tick even when that provider's own fetch isn't due or keeps failing.
    private func clearPassedResets(now: Date = Date()) {
        for (id, state) in providerStates where !id.resetsAtIsRunOutEstimate {
            guard let cleared = state.usage?.clearingPassedResets(now: now, readAt: state.lastSynced) else { continue }
            providerStates[id] = ProviderState(
                connection: state.connection,
                usage: cleared,
                error: state.error,
                lastSynced: state.lastSynced,
                isLoading: state.isLoading
            )
        }
    }

    /// Frozen numbers must not read as live: once a provider needs re-authorization
    /// (or can't be used at all) its old usage would otherwise keep driving the menu
    /// bar ring, widgets and badge — e.g. a Gemini tab frozen on its last day forever.
    nonisolated static func usageToKeep(
        _ usage: ProviderUsageSnapshot?,
        for connection: ProviderConnectionState
    ) -> ProviderUsageSnapshot? {
        switch connection {
        case .needsKeychainAccess, .authExpired, .unavailable: return nil
        default: return usage
        }
    }

    private func usageToKeep(
        _ usage: ProviderUsageSnapshot?,
        for connection: ProviderConnectionState
    ) -> ProviderUsageSnapshot? {
        Self.usageToKeep(usage, for: connection)
    }

    // MARK: - Fetch ordering

    /// Per provider, the number of the latest fetch started and of the newest one
    /// applied. Several entry points fetch directly (poll loop, network-restored
    /// retry, the popover's stale refresh, Refresh, the extension watcher), so two
    /// fetches of one provider can overlap; the one that started later wins.
    @ObservationIgnored private var fetchesStarted: [ProviderId: Int] = [:]
    @ObservationIgnored private var newestFetchApplied: [ProviderId: Int] = [:]

    private func beginFetch(_ id: ProviderId) -> Int {
        let generation = (fetchesStarted[id] ?? 0) + 1
        fetchesStarted[id] = generation
        return generation
    }

    /// A fetch that started later has already been applied, so this one's result
    /// (including an error path that puts back the numbers it started from) is stale.
    private func isSuperseded(_ id: ProviderId, generation: Int) -> Bool {
        (newestFetchApplied[id] ?? 0) > generation
    }

    /// Actor reentrancy guard: a "not connected" result computed from a stale snapshot
    /// must not overwrite a connection that was granted while we were awaiting. And an
    /// older fetch finishing after a newer one must not put back older numbers.
    private func applyFetched(
        _ newState: ProviderState,
        id: ProviderId,
        startedFrom start: ProviderState,
        generation: Int
    ) {
        guard !isSuperseded(id, generation: generation) else { return }
        if !start.connection.isConnected,
           !newState.connection.isConnected,
           providerStates[id]?.connection.isConnected == true {
            return
        }
        providerStates[id] = newState
        newestFetchApplied[id] = generation
        clearExportedSnapshotIfNotShown(id)
    }

    /// The extension shows the Mac's own readings. Once a provider can't show numbers
    /// here (signed out, not installed, auth expired, …) or the user hid it, stop
    /// serving its last reading to the browser (audit C4). No-op when nothing is exported.
    private func clearExportedSnapshotIfNotShown(_ id: ProviderId) {
        guard let exporter = macSideStateExporter else { return }
        let connected = providerStates[id]?.connection.isConnected == true
        guard !connected || hiddenProviders.contains(id) else { return }
        Task { await exporter.clearNativeSnapshot(provider: id.rawValue) }
    }

    /// Fetch a single provider by ID (called by the per-provider polling loop).
    /// Internal rather than private so the state machine can be tested.
    func fetchProvider(_ id: ProviderId) async {
        // A poll loop already running when demo mode turns on keeps ticking. Its
        // real numbers would hit the notification evaluator and fire "ready again"
        // alerts against slammed demo values, so demo mode skips live fetches here.
        guard !demoModeEnabled else { return }
        guard let provider = providers[id] else { return }
        clearPassedResets()
        let generation = beginFetch(id)
        let currentState = providerStates[id] ?? .empty
        if currentState.connection.isConnected {
            providerStates[id] = ProviderState(
                connection: currentState.connection,
                usage: currentState.usage,
                error: currentState.error,
                lastSynced: currentState.lastSynced,
                isLoading: true
            )
        }
        var newState = await fetchSingleProvider(
            id: id, provider: provider, currentState: currentState, generation: generation
        )
        // Just (re)connected with no numbers: fetch them now rather than leaving the tab
        // empty until the next poll. Cheap for Claude, which reuses the reading its
        // connection check just made (audit A8).
        if !currentState.connection.isConnected, newState.connection.isConnected, newState.usage == nil {
            newState = await fetchSingleProvider(id: id, provider: provider, currentState: newState, generation: generation)
        }
        applyFetched(newState, id: id, startedFrom: currentState, generation: generation)
        pushToWidgets()
    }

    /// Re-reads every extension-fed pool from `ext-side.json` and publishes the result.
    ///
    /// Triggered by the file watcher, so it must stay cheap and side-effect-free for native
    /// providers: it only touches web pools (plus ElevenLabs when it has no Mac API key,
    /// i.e. when its numbers come from the extension). Widgets are rewritten only if
    /// something actually changed — the extension heartbeat rewrites the file every
    /// minute, and reloading widget timelines that often would burn WidgetKit's budget.
    func refreshBridgeProviders() async {
        guard !demoModeEnabled, pollingStarted else { return }
        clearPassedResets()
        var changed = false
        for id in await bridgeFedProviderIds() {
            guard let provider = providers[id] else { continue }
            let generation = beginFetch(id)
            let before = providerStates[id] ?? .empty
            var after = await fetchSingleProvider(id: id, provider: provider, currentState: before, generation: generation)
            // A pool that just became connected has no numbers yet — fetch them now rather
            // than on the next poll.
            if !before.connection.isConnected, after.connection.isConnected, after.usage == nil {
                after = await fetchSingleProvider(id: id, provider: provider, currentState: after, generation: generation)
            }
            if Self.bridgeStateDiffers(before, after) { changed = true }
            applyFetched(after, id: id, startedFrom: before, generation: generation)
        }
        if changed { pushToWidgets() }
    }

    private func bridgeFedProviderIds() async -> [ProviderId] {
        var ids = WebCompanionProvider.webOnlyPools
        if let elevenLabs = providers[.elevenlabs] as? ElevenLabsProvider, await elevenLabs.isBridgeFed {
            ids.append(.elevenlabs)
        }
        return ids
    }

    /// Whether a refresh produced something worth republishing (new reading, or the pool
    /// appeared / disappeared). Compares the reading's capture time, not the numbers, so an
    /// identical re-read is a no-op.
    nonisolated static func bridgeStateDiffers(_ before: ProviderState, _ after: ProviderState) -> Bool {
        before.connection != after.connection
            || before.usage?.capturedAt != after.usage?.capturedAt
            || (before.usage == nil) != (after.usage == nil)
    }

    /// Fetch all providers concurrently (used by manual refresh)
    private func fetchAllProviders() async {
        clearPassedResets()
        for (id, _) in providerPairs {
            let currentState = providerStates[id] ?? .empty
            if currentState.connection.isConnected {
                providerStates[id] = ProviderState(
                    connection: currentState.connection,
                    usage: currentState.usage,
                    error: currentState.error,
                    lastSynced: currentState.lastSynced,
                    isLoading: true
                )
            }
        }
        let starts = Dictionary(uniqueKeysWithValues: providerPairs.map { ($0.0, providerStates[$0.0] ?? .empty) })
        let generations = Dictionary(uniqueKeysWithValues: providerPairs.map { ($0.0, beginFetch($0.0)) })
        await withTaskGroup(of: (ProviderId, ProviderState).self) { group in
            for (id, provider) in providerPairs {
                let currentState = providerStates[id] ?? .empty
                let generation = generations[id] ?? 0
                group.addTask {
                    let newState = await self.fetchSingleProvider(
                        id: id, provider: provider, currentState: currentState, generation: generation
                    )
                    return (id, newState)
                }
            }

            for await (id, newState) in group {
                applyFetched(newState, id: id, startedFrom: starts[id] ?? .empty, generation: generations[id] ?? 0)
            }
        }
        pushToWidgets()
    }

    // MARK: - Bridge Snapshot Conversion

    /// Converts a native `ProviderUsageSnapshot` into the wire-format `BridgeSnapshot`
    /// that MacSideStateExporter writes to mac-side.json.
    ///
    /// `WindowUsage.utilization` is 0–100 (percentage); `BridgeWindow.utilization` is
    /// 0–1 (fraction). The division normalises the value for the extension.
    private func makeBridgeSnapshot(from snapshot: ProviderUsageSnapshot, provider: ProviderId) -> BridgeSnapshot {
        func makeBridgeWindow(_ window: WindowUsage) -> BridgeWindow {
            BridgeWindow(
                label: window.label,
                utilization: window.utilization / 100.0,
                resetsAt: window.resetsAt,
                windowDurationSec: window.windowDuration,
                sublabelOverride: window.sublabelOverride,
                showsResetWithOverride: window.showsResetWithOverride
            )
        }

        return BridgeSnapshot(
            provider: provider.rawValue,
            capturedAt: Date(),
            estimated: nil,
            shortWindow: makeBridgeWindow(snapshot.shortWindow),
            longWindow: snapshot.longWindow.map { makeBridgeWindow($0) },
            planLabel: snapshot.planLabel
        )
    }

    /// True when the provider's latest reading came from the extension over the bridge
    /// rather than from the Mac's own credentials. Web-only pools are always bridge-fed;
    /// ElevenLabs is dual-source and reports which one it used.
    nonisolated static func isBridgeSourced(_ provider: any UsageProvider) async -> Bool {
        if let gated = provider as? SimulatedSignOutProvider { return await isBridgeSourced(gated.base) }
        if provider is WebCompanionProvider { return true }
        if let elevenLabs = provider as? ElevenLabsProvider { return await elevenLabs.lastSource == .bridge }
        return false
    }

    // MARK: - Widget Push

    /// Set once the first detection pass has finished: from then on an empty provider
    /// list is the real answer, not startup noise.
    @ObservationIgnored private var hasDetected = false

    /// An empty write before detection would blank the widgets for nothing. After it,
    /// an empty list must be written — every provider hidden, or the only one signed
    /// out — or the widgets keep showing the old numbers forever (audit B2-3). A
    /// visible provider needing re-auth also forces the write, so its frozen numbers
    /// stop looking live.
    nonisolated static func shouldWriteWidgets(entryCount: Int, needsReauth: Bool, detectionDone: Bool) -> Bool {
        entryCount > 0 || needsReauth || detectionDone
    }

    /// Push current usage data to the shared App Group store for WidgetKit.
    /// Uses visibleProviders so the widget respects the user's sort order and hidden providers.
    private func pushToWidgets() {
        guard !isShutDownForUninstall else { return }
        let entries: [(ProviderId, ProviderUsageSnapshot)] = visibleProviders.compactMap { id in
            guard let usage = providerStates[id]?.usage else { return nil }
            return (id, usage)
        }
        let needsReauth = visibleProviders.contains { needsReauthorization(providerStates[$0]?.connection) }
        guard Self.shouldWriteWidgets(entryCount: entries.count, needsReauth: needsReauth,
                                      detectionDone: hasDetected) else { return }
        let syncedAt = providerStates.compactMapValues(\.lastSynced)
        WidgetDataStore.write(providers: entries, syncedAt: syncedAt)
    }

    /// `generation` is the fetch's number from `beginFetch`: a reading that a newer
    /// fetch has already replaced is returned for `applyFetched` to drop, without
    /// caching, alerting on or exporting it.
    private func fetchSingleProvider(
        id: ProviderId,
        provider: any UsageProvider,
        currentState: ProviderState,
        generation: Int
    ) async -> ProviderState {
        // Skip providers that aren't connected — just re-check detection
        guard currentState.connection.isConnected else {
            let newConnection = await provider.checkConnection()
            if newConnection != currentState.connection {
                return ProviderState(
                    connection: newConnection,
                    usage: usageToKeep(currentState.usage, for: newConnection),
                    error: currentState.error,
                    lastSynced: currentState.lastSynced,
                    isLoading: false
                )
            }
            return currentState
        }

        do {
            let snapshot = try await provider.fetchUsage()
            // `applyFetched` drops it either way; this just skips the side effects.
            guard !isSuperseded(id, generation: generation) else { return currentState }
            SettingsService.cacheUsage(snapshot, for: id)
            // Evaluate thresholds after every successful fetch — except last-known web
            // readings: an alert (or "ready again") hours after the fact is noise. The
            // moment a fresh reading lands it is evaluated like any other.
            if !WebPoolFreshness.isStale(snapshot, id: id) {
                notificationService.evaluate(
                    providerId: id,
                    snapshot: snapshot,
                    connection: currentState.connection
                )
            }

            // Push a fresh bridge snapshot alongside the widget write.
            // A reading that came FROM the extension must never go back to it as a
            // "native" snapshot — it would loop (and the extension would show the Mac's
            // echo as if the Mac had measured it). Only the Mac's own reads are exported.
            if let exporter = macSideStateExporter {
                // A hidden provider isn't shown in the extension either (audit C4).
                let bridgeSourced = await Self.isBridgeSourced(provider)
                if isSuperseded(id, generation: generation) {
                    // A newer fetch exported its own reading while we were awaiting.
                } else if hiddenProviders.contains(id) || bridgeSourced {
                    await exporter.clearNativeSnapshot(provider: id.rawValue)
                } else {
                    let bridgeSnap = makeBridgeSnapshot(from: snapshot, provider: id)
                    await exporter.setNativeSnapshot(bridgeSnap)
                }
            }

            return ProviderState(
                connection: currentState.connection,
                usage: snapshot,
                error: nil,
                // A relayed reading's age is when the extension read it, not when we looked.
                lastSynced: snapshot.capturedAt ?? Date(),
                isLoading: false
            )
        } catch let error as AppError {
            if error.needsKeychainAccess {
                // Usage is dropped (like authExpired) so stale numbers aren't
                // shown as live in the popover and menu bar while we wait for the user.
                return ProviderState(
                    connection: .needsKeychainAccess,
                    usage: nil,
                    error: nil,
                    lastSynced: currentState.lastSynced,
                    isLoading: false
                )
            }
            // The credential is gone (signed out, key or PAT deleted, the extension's reading
            // expired) or, for Copilot, the account has no access: re-derive the real state
            // (.installedNoAuth / .notInstalled) instead of staying "connected" over frozen
            // numbers. Applies to every provider: Runway, Stability and Copilot used to
            // stay connected until relaunch after a Disconnect (audit M3-2).
            if case .notAuthenticated = error {
                return ProviderState(
                    connection: await provider.checkConnection(),
                    usage: nil,
                    error: nil,
                    lastSynced: currentState.lastSynced,
                    isLoading: false
                )
            }
            if error.isTokenExpired {
                return ProviderState(
                    connection: .authExpired,
                    usage: nil,
                    error: error,
                    lastSynced: currentState.lastSynced,
                    isLoading: false
                )
            }
            // The old numbers stay (marked by `error`), minus any window that has reset.
            return ProviderState(
                connection: currentState.connection,
                usage: Self.usageClearingPassedResets(currentState.usage, for: id, readAt: currentState.lastSynced),
                error: error,
                lastSynced: currentState.lastSynced,
                isLoading: false
            )
        } catch {
            return ProviderState(
                connection: currentState.connection,
                usage: Self.usageClearingPassedResets(currentState.usage, for: id, readAt: currentState.lastSynced),
                error: .unexpectedError(underlying: error),
                lastSynced: currentState.lastSynced,
                isLoading: false
            )
        }
    }

    // MARK: - Debug Helpers

    /// Resets onboarding state so the guided flow re-runs on next launch.
    /// Only callable from debug/beta builds via `DebugMenuView`.
    func resetOnboardingForDebug() {
        hasCompletedOnboarding = false
        pollingStarted = false
    }

    // MARK: - Demo Data

    /// Demo mode marked every provider connected with fixture numbers. Turning it off
    /// starts again from the real cache and real detection (as at launch), so a provider
    /// the user doesn't have can't stay "connected" with demo numbers (audit A13).
    private func leaveDemoMode() {
        seedStatesFromCache()
        guard pollingStarted else {
            // Demo mode was on at launch, so live polling never started.
            startPolling()
            return
        }
        Task {
            await detectProviders()
            await fetchAllProviders()
        }
    }

    /// Injects fixture snapshots for every known provider and writes them to
    /// the shared widget store so the menu-bar rings and widgets also reflect
    /// demo data. The `connected` state is synthesised so all providers appear
    /// as tabs — the demo is only meaningful when every UI surface is populated.
    ///
    /// Called from `demoModeEnabled.didSet` and `refresh()` while demo mode is on.
    /// Applies fixture data for demo mode. When `fireNotifications` is true, each
    /// connected provider is run through `notificationService.evaluate` exactly as
    /// the live fetch path does — so the slam buttons can be used to test threshold
    /// notifications (slam to 0% to reset the hysteresis, then to 90/100% to fire).
    /// Plain demo-on leaves it false so toggling demo mode doesn't spam alerts.
    ///
    /// `widgetStoreURL` is a test seam: visual tests point it at a scratch file so they never
    /// overwrite the running app's live widget data. Nil = the real App Group store.
    func applyDemoData(
        snapshots: [ProviderId: ProviderUsageSnapshot],
        fireNotifications: Bool = false,
        widgetStoreURL: URL? = nil
    ) {
        let now = Date()
        for id in ProviderId.allCases {
            if let snapshot = snapshots[id] {
                let connection: ProviderConnectionState = .connected(plan: snapshot.planLabel)
                providerStates[id] = ProviderState(
                    connection: connection,
                    usage: snapshot,
                    error: nil,
                    lastSynced: now,
                    isLoading: false
                )
                if fireNotifications {
                    notificationService.evaluate(providerId: id, snapshot: snapshot, connection: connection)
                }
            } else {
                // Provider has no demo snapshot (e.g. suno, udio) — mark not installed
                // so it doesn't show up as a blank tab.
                providerStates[id] = .empty
            }
        }

        // Ensure a tab is selected
        if selectedTab == nil || providerStates[selectedTab ?? .claude]?.connection.isConnected != true {
            selectedTab = visibleProviders.first ?? .claude
        }

        // Push demo data to the widget App Group so menu-bar rings and desktop
        // widgets render fixture values instead of stale/empty live data.
        let entries: [(ProviderId, ProviderUsageSnapshot)] = visibleProviders.compactMap { id in
            guard let usage = providerStates[id]?.usage else { return nil }
            return (id, usage)
        }
        if !entries.isEmpty {
            WidgetDataStore.write(providers: entries, to: widgetStoreURL)
        }
    }
}
