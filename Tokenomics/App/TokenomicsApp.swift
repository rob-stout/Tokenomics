import AppKit
import SwiftUI
import UserNotifications
import os

// MARK: - Entry point

/// Picks what this process runs. The unit tests use the app as their host, and
/// launching the real app there would start polling with the owner's
/// credentials, Sparkle, the browser bridge, widget writes and the onboarding
/// window. The test host gets an empty app instead; production is unchanged.
@main
enum AppEntryPoint {
    @MainActor
    static func main() {
        if RuntimeEnvironment.isRunningTests {
            TestHostApp.main()
        } else {
            TokenomicsApp.main()
        }
    }
}

/// Keeps an app run loop going for XCTest without any of the app's scenes,
/// view model or app delegate.
struct TestHostApp: App {
    var body: some Scene {
        Settings { EmptyView() }
    }
}

struct TokenomicsApp: App {
    // @State, not @StateObject: the App only owns the view model — the views
    // observe it. With @StateObject every published change (each poll result)
    // re-evaluated the whole scene, rebuilding the MenuBarExtra each time.
    @State private var viewModel = UsageViewModel()
    @State private var updaterService = UpdaterService()
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        MenuBarExtra {
            PopoverView(viewModel: viewModel, updaterService: updaterService)
        } label: {
            // First-launch routing + polling kickoff live inside MenuBarLabel so
            // the view's environment (openWindow) is available. startPolling()
            // is gated on hasCompletedOnboarding inside the view model.
            MenuBarLabel(viewModel: viewModel)
                .onAppear {
                    // Hand the view model the bridge exporter at launch, not on the first
                    // popover open: until then every native reading went unexported and
                    // the extension kept showing the previous session's numbers. Order
                    // against MenuBarLabel's own onAppear doesn't matter: both run in this
                    // main-actor turn, and polling's first export happens in a later Task.
                    viewModel.macSideStateExporter = appDelegate.macSideStateExporter
                    // An uninstall stops everything that writes the files it deletes
                    // before it deletes them (R6).
                    let model = viewModel
                    let exporter = appDelegate.macSideStateExporter
                    let webCompanion = appDelegate.webCompanionService
                    UninstallViewModel.shared.stopWriters = {
                        await model.shutDownForUninstall()
                        await exporter.shutDown()
                        await webCompanion.stopWatching()
                    }
                }
        }
        .menuBarExtraStyle(.window)

        // MARK: - Onboarding Window

        onboardingWindow

        // MARK: - Uninstall Window

        uninstallWindow
    }

    /// Restoration disabled on macOS 15+ for the same reason as onboarding:
    /// quitting with this window open would otherwise reopen it, unasked, on
    /// the next launch.
    private var uninstallWindow: some Scene {
        uninstallScene()
    }

    private func uninstallScene() -> some Scene {
        let base = Window("Uninstall Tokenomics", id: "uninstall") {
            UninstallWindowRoot()
        }
        .windowResizability(.contentSize)
        .windowStyle(.titleBar)
        .handlesExternalEvents(matching: [])

        if #available(macOS 15.0, *) {
            return base.restorationBehavior(.disabled)
        }
        return base
    }

    /// Onboarding window with restoration disabled on macOS 15+.
    ///
    /// `@SceneBuilder` doesn't support `if #available`, so the conditional is
    /// applied in a plain function that returns `any Scene`. On macOS 14 the
    /// belt is the `.accessory` activation policy set in `applicationDidFinishLaunching`.
    private var onboardingWindow: some Scene {
        onboardingScene()
    }

    private func onboardingScene() -> some Scene {
        // `Window` (not `WindowGroup`) is single-instance: every entry point
        // (launcher card, detection nudge, "guided setup") calls
        // openWindow(id: "onboarding"), and Window just brings the existing one
        // forward instead of spawning duplicates. WindowGroup spawned a new
        // window on each call.
        let base = Window("Tokenomics", id: "onboarding") {
            OnboardingWindowRoot(viewModel: viewModel, webCompanion: appDelegate.webCompanionService)
        }
        .windowResizability(.contentSize)
        .defaultSize(width: 720, height: 560)
        .windowStyle(.titleBar)
        // A tokenomics:// link that launches the app (widget ↻ while quit)
        // would otherwise be routed to this window and open it. The app
        // delegate handles every link itself.
        .handlesExternalEvents(matching: [])

        if #available(macOS 15.0, *) {
            return base.restorationBehavior(.disabled)
        }
        return base
    }
}

// MARK: - Onboarding window root

/// Wraps ConnectorContainer for the onboarding WindowGroup.
/// Switches NSApplication's activation policy to `.regular` so the window is
/// focusable (LSUIElement is still `true` — no Dock icon except while this view
/// is visible), then restores `.accessory` when it disappears and no other
/// window (e.g. Uninstall) still needs it.
struct OnboardingWindowRoot: View {
    var viewModel: UsageViewModel
    var webCompanion: any WebCompanionStateProvider
    @Environment(\.dismissWindow) private var dismissWindow

    var body: some View {
        ConnectorContainer(viewModel: viewModel, webCompanion: webCompanion) {
            // Onboarding finished. Close the window, focus the app, then pop the
            // menu-bar popover open so the user lands on their usage (no
            // first-party API exists — see StatusItemPresenter). A short delay
            // lets the window dismiss + the status item settle first — opening
            // immediately can silently no-op.
            NSApp.activate(ignoringOtherApps: true)
            dismissWindow(id: "onboarding")
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                StatusItemPresenter.open()
            }
        }
        .frame(width: 720, height: 560)
        .background(Tokens.DynamicColor.bg.ignoresSafeArea())
        .onAppear {
            NSApplication.shared.setActivationPolicy(.regular)
            NSApp.activate(ignoringOtherApps: true)
        }
        .onDisappear {
            AccessoryPolicy.restoreIfNoWindowsRemain()
        }
    }
}

// MARK: - Uninstall window root

/// Hosts `UninstallView`. Like `OnboardingWindowRoot`, switches to `.regular` while
/// visible so the window can take focus (LSUIElement apps can't otherwise).
struct UninstallWindowRoot: View {
    @Environment(\.dismissWindow) private var dismissWindow
    private let model = UninstallViewModel.shared

    var body: some View {
        UninstallView(
            phase: model.phase,
            onCancel: { dismissWindow(id: "uninstall") },
            onUninstall: { model.uninstall() },
            onDone: { model.done() }
        )
        .onAppear {
            model.windowAppeared()
            NSApplication.shared.setActivationPolicy(.regular)
            NSApp.activate(ignoringOtherApps: true)
        }
        .onDisappear {
            // Closing the window after Uninstall was clicked (red button, ⌘W)
            // quits, now or as soon as the removal finishes.
            model.windowClosed()
            AccessoryPolicy.restoreIfNoWindowsRemain()
        }
    }
}

/// Lets `UninstallViewModel` bring its window back after it was closed, when
/// the app couldn't be moved to the Trash and the person must be told to drag
/// it there. The action comes from the menu-bar label, which exists for the
/// app's whole life, unlike the uninstall window's own views.
@MainActor
enum UninstallWindowOpener {
    static var openWindow: OpenWindowAction?

    static func open() {
        if let openWindow {
            openWindow(id: "uninstall")
            NSApp.activate(ignoringOtherApps: true)
        } else {
            // Shouldn't happen (the label sets it at launch). Showing the app in
            // Finder at least points at what's left to drag to the Trash.
            NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
        }
    }
}

// MARK: - Activation policy

/// Onboarding and Uninstall both switch the app to `.regular` while open. When
/// one closes, dropping back to `.accessory` while the other is still open
/// would take away that window's Dock icon and menu bar.
@MainActor
enum AccessoryPolicy {
    /// Deferred a turn so the window that's closing has left the screen first.
    static func restoreIfNoWindowsRemain() {
        DispatchQueue.main.async {
            if !anotherMainWindowOpen(in: NSApp.windows) {
                NSApplication.shared.setActivationPolicy(.accessory)
            }
        }
    }

    /// The popover's panel can't become main, so it doesn't count.
    static func anotherMainWindowOpen(in windows: [NSWindow]) -> Bool {
        windows.contains { $0.isVisible && $0.canBecomeMain }
    }
}

// MARK: - Bridge notification names

extension Notification.Name {
    /// Posted by AppDelegate when the extension requests a native-provider refresh.
    /// Observed by UsageViewModel on the main actor to trigger re-polling.
    static let tokenomicsBridgeRefreshRequested = Notification.Name("tokenomicsBridgeRefreshRequested")
    /// Posted whenever `ext-side.json` is re-read — new web-pool numbers are available.
    static let tokenomicsExtSideStateChanged = Notification.Name("tokenomicsExtSideStateChanged")

    /// Posted by SettingsService.setVisibility after each provider visibility change.
    /// Object is the ProviderId.rawValue String; userInfo contains the ProviderVisibilitySetting.
    static let tokenomicsProviderVisibilityChanged = Notification.Name("tokenomicsProviderVisibilityChanged")

    /// Posted by SettingsService.recordProviderOrderChange when the USER reorders tabs
    /// (never for an order adopted from the extension). userInfo["setting"] is a ProviderOrderSetting.
    static let tokenomicsProviderOrderChanged = Notification.Name("tokenomicsProviderOrderChanged")
}

// MARK: - AppDelegate

/// Handles tokenomics:// deep links via NSAppleEventManager instead of .onOpenURL,
/// which fires incorrectly in MenuBarExtra and causes performance issues.
///
/// Also owns the two long-lived bridge services (WebCompanionService and
/// MacSideStateExporter) so they survive across SwiftUI scene reconstructions.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "AppDelegate")

    // MARK: - Bridge Services (app-lifetime singletons)

    /// Watches ext-side.json for incoming web-companion data.
    let webCompanionService = WebCompanionService(onRefreshRequested: {
        // WebCompanionService fires this on an arbitrary actor. Post a notification
        // so UsageViewModel (@MainActor) can pick it up safely on the main queue.
        NotificationCenter.default.post(name: .tokenomicsBridgeRefreshRequested, object: nil)
    }, onStateChanged: {
        NotificationCenter.default.post(name: .tokenomicsExtSideStateChanged, object: nil)
    })

    /// Writes mac-side.json with native snapshots, settings, and pending commands.
    /// Under unit tests (this app is their host) writes go to a throwaway dir, so a
    /// test run never pushes test data to the user's real extension.
    let macSideStateExporter: MacSideStateExporter = {
        if RuntimeEnvironment.isRunningTests {
            let dir = FileManager.default.temporaryDirectory
                .appendingPathComponent("TokenomicsTestHostBridge", isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            return MacSideStateExporter(containerURL: dir)
        }
        return MacSideStateExporter(mirrorURLs: [BridgeFileIO.groupContainerURL()])
    }()

    // MARK: - Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Belt-and-suspenders: ensure we start as a menu-bar agent even if SwiftUI
        // auto-restored an onboarding window from a previous session.
        NSApplication.shared.setActivationPolicy(.accessory)

        NSAppleEventManager.shared().setEventHandler(
            self,
            andSelector: #selector(handleGetURL(_:withReplyEvent:)),
            forEventClass: AEEventClass(kInternetEventClass),
            andEventID: AEEventID(kAEGetURL)
        )

        // Clicking a notification opens the popover (and any pending reset confetti).
        UNUserNotificationCenter.current().delegate = self

        // Unit tests launch this app as their host. Skip the browser bridge there so a
        // test run can't repoint the browsers' connector at the test build or push test
        // data (e.g. a shuffled tab order) to the user's real extension.
        guard !RuntimeEnvironment.isRunningTests else { return }
        installNMHManifests()
        startBridgeServices()
    }

    // MARK: - Quit

    /// How long a quit waits for a running uninstall. A normal run takes a few
    /// seconds (most of it deleting the private CLI copies); this leaves room for
    /// a slow disk or for answering a Keychain prompt. It's a limit at all
    /// because a step that hangs would otherwise block quit, logout and restart
    /// for good; after it, the app quits with the cleanup unfinished.
    private static let uninstallQuitLimit: Duration = .seconds(30)

    /// Every quit path (⌘Q, the popover's Quit, logout, restart) comes through
    /// here, so a quit mid-uninstall waits for the cleanup to finish.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let model = UninstallViewModel.shared
        let quitNow = model.shouldTerminateNow {
            NSApp.reply(toApplicationShouldTerminate: true)
        }
        guard !quitNow else { return .terminateNow }
        Self.log.info("Quit requested during uninstall; waiting for it to finish")
        Task { @MainActor in
            try? await Task.sleep(for: Self.uninstallQuitLimit)
            model.releasePendingTermination()
        }
        return .terminateLater
    }

    /// A clean quit tells the browser extension at once that the app stopped,
    /// instead of it noticing when the heartbeat goes stale (up to 5 minutes).
    /// Runs only once the quit is really happening, so it comes after any quit
    /// `applicationShouldTerminate` held for an uninstall.
    func applicationWillTerminate(_ notification: Notification) {
        guard Self.shouldMarkBridgeStopped(
            isRunningTests: RuntimeEnvironment.isRunningTests,
            uninstallPhase: UninstallViewModel.shared.phase
        ) else { return }
        // The process ends when this returns, so wait (briefly) for the write.
        // The exporter is an actor off the main thread, so this can't deadlock.
        let exporter = macSideStateExporter
        let written = DispatchSemaphore(value: 0)
        Task.detached {
            await exporter.markStopped()
            written.signal()
        }
        if written.wait(timeout: .now() + 1) == .timedOut {
            Self.log.error("Timed out marking the bridge stopped on quit")
        }
    }

    /// Not under tests (no bridge running), and not once an uninstall has
    /// started: it deletes the Bridge folder, and writing would recreate it.
    nonisolated static func shouldMarkBridgeStopped(
        isRunningTests: Bool,
        uninstallPhase: UninstallView.Phase
    ) -> Bool {
        !isRunningTests && uninstallPhase == .confirming
    }

    // MARK: - NMH Manifest Install

    private func installNMHManifests() {
        do {
            let result = try NMHManifestInstaller.installAll()
            Self.log.info("NMH manifest install: written=\(result.written) unchanged=\(result.unchanged) skipped=\(result.skipped) failed=\(result.failed)")
        } catch {
            // Never crash the app over a manifest install failure.
            // Users without a Chromium browser simply won't get the bridge.
            Self.log.error("NMH manifest install failed: \(error)")
        }
    }

    // MARK: - Bridge Service Startup

    private func startBridgeServices() {
        Task {
            let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0"
            await macSideStateExporter.setMacAppVersion(version)

            // Seed visibility from UserDefaults so the exporter's first write to
            // mac-side.json reflects the user's saved settings immediately.
            SettingsService.seedVisibilityStampsIfNeeded()
            let savedVisibility = SettingsService.providerVisibility
            for (key, setting) in savedVisibility {
                await macSideStateExporter.setVisibility(setting, for: key)
            }
            // Always export the order (epoch-stamped if the user never reordered) so
            // the extension adopts the Mac's order out of the box.
            await macSideStateExporter.setProviderOrder(SettingsService.providerOrderSetting)
            // Lets the bridge hosts tell this running app from a file left by a quit one.
            await macSideStateExporter.startHeartbeat()
        }

        Task {
            await webCompanionService.startWatching()
        }
    }

    // MARK: - URL Handler

    @objc private func handleGetURL(_ event: NSAppleEventDescriptor, withReplyEvent reply: NSAppleEventDescriptor) {
        guard let urlString = event.paramDescriptor(forKeyword: keyDirectObject)?.stringValue,
              let url = URL(string: urlString),
              let route = DeepLinkRoute(url: url) else { return }

        switch route {
        case .share:
            showShareSheet()
        case .openPopover:
            // An accessory app has no window to bring forward, so activating
            // alone showed nothing. Open the popover after a beat, as
            // ShowUsageIntent does, so the widget host has let go of focus.
            NSApp.activate(ignoringOtherApps: true)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                StatusItemPresenter.open()
            }
        case .refresh:
            // Widget refresh button. On a cold launch this lands before or
            // just after the startup poll — either way the data is fresh.
            // Hold widget reloads past the ↻ turn (600ms) so it isn't cut short.
            // The turn starts only once WidgetKit redraws after the tap, which can
            // trail this link by a few hundred ms — hence the margin.
            WidgetReloadGate.hold(for: 1.2)
            RefreshThrottle.requestRefresh()
        }
    }

    private func showShareSheet() {
        let shareURL = URL(string: "https://trytokenomics.com")!
        let shareText = "Tokenomics — see your AI usage limits at a glance. Free and source-available."
        let items: [Any] = [shareText, shareURL]

        let picker = NSSharingServicePicker(items: items)
        // An accessory app that isn't active may not show the picker at all.
        NSApp.activate(ignoringOtherApps: true)
        // Prefer the main menu bar item: the first visible window can be a
        // status-bar replica on another display.
        if let button = StatusItemPresenter.button {
            picker.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        } else if let window = NSApp.windows.first(where: { $0.isVisible }) {
            let view = window.contentView ?? window.contentViewController?.view ?? NSView()
            picker.show(relativeTo: view.bounds, of: view, preferredEdge: .minY)
        }
    }
}

// MARK: - MenuBarLabel

/// The menu bar label — shows ring + percentage for one provider.
/// Smart mode picks the worst-of-N; pinned mode shows the user's choice.
struct MenuBarLabel: View {
    var viewModel: UsageViewModel
    @Environment(\.openWindow) private var openWindow
    @AppStorage(SettingsService.colorModeKey, store: AppDefaults.store) private var colorMode: ColorMode = .transparent

    private var ringColors: MenuBarRingsRenderer.RingColors {
        .init(isDark: MenuBarAppearance.shared.isDark, isFullColor: colorMode == .full)
    }

    var body: some View {
        HStack(spacing: 0) {
            switch viewModel.menuBarState {
            case .error:
                Image(systemName: "exclamationmark.triangle")
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(Color.red)

            case .unauthenticated:
                Image(nsImage: MenuBarRingsRenderer.image(
                    fiveHourFraction: 0,
                    sevenDayFraction: 0,
                    fiveHourPace: 0,
                    sevenDayPace: 0,
                    colors: ringColors
                ))

            default:
                ringLabel
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(viewModel.menuBarTooltip)
        .help(viewModel.menuBarTooltip)
        .onAppear {
            MenuBarAppearance.shared.start()
            UninstallWindowOpener.openWindow = openWindow
            RefreshThrottle.isRefreshInProgress = { viewModel.isLoading } // app-lifetime view model
            // First-launch users go through the guided flow before polling so
            // the keychain / cross-app TCC prompts come from a known UI moment
            // (PermissionsStep) instead of firing blind on app launch.
            if !viewModel.hasCompletedOnboarding {
                openWindow(id: "onboarding")
            }
            // Always-safe call — startPolling no-ops when not yet onboarded.
            viewModel.startPolling()
        }
    }

    // MARK: - Ring + Percentage

    @ViewBuilder
    private var ringLabel: some View {
        if let usage = activeUsage {
            if let longWindow = usage.longWindow {
                Image(nsImage: MenuBarRingsRenderer.image(
                    fiveHourFraction: usage.shortWindow.utilization / 100,
                    sevenDayFraction: longWindow.utilization / 100,
                    fiveHourPace: usage.shortWindow.pace,
                    sevenDayPace: longWindow.pace,
                    colors: ringColors
                ))
            } else {
                Image(nsImage: MenuBarRingsRenderer.singleRingImage(
                    fraction: usage.shortWindow.utilization / 100,
                    pace: usage.shortWindow.pace,
                    colors: ringColors
                ))
            }

            Text("\(Int(usage.shortWindow.utilization))%")
                .font(.caption)
                .monospacedDigit()
                .foregroundStyle(Color.secondary)
                .padding(.leading, 6)
        } else {
            // No snapshot yet (loading or just-connected with no usage data) —
            // show empty rings rather than a bare "—". The renderer always draws
            // the tracks; pace dots are gated on pace > 0 so they're naturally
            // omitted when the window hasn't started elapsing.
            Image(nsImage: MenuBarRingsRenderer.image(
                fiveHourFraction: 0,
                sevenDayFraction: 0,
                fiveHourPace: 0,
                sevenDayPace: 0,
                colors: ringColors
            ))

            Text("0%")
                .font(.caption)
                .monospacedDigit()
                .foregroundStyle(Color.secondary)
                .padding(.leading, 6)
        }
    }

    /// The usage snapshot to display: pinned provider if set, otherwise worst-of-N.
    private var activeUsage: ProviderUsageSnapshot? {
        if let pinned = viewModel.pinnedProviders.first,
           let usage = viewModel.providerStates[pinned]?.usage {
            return usage
        }
        return viewModel.worstOfNUsage()
    }
}

// MARK: - Notification clicks

extension AppDelegate: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let rawId = response.notification.request.content.userInfo[NotificationTabRequest.providerKey] as? String
        await MainActor.run {
            NotificationTabRequest.pending = rawId.flatMap(ProviderId.init(rawValue:))
            StatusItemPresenter.open()
        }
    }

    /// Setting a delegate means banners are only shown while we're frontmost if
    /// we say so — keep them showing as they did before.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }
}
