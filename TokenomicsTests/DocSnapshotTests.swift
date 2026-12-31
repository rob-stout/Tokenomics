import XCTest
import SwiftUI
@testable import Tokenomics

/// Renders the real popover screens to PNGs for the design guide
/// (`docs/brand/assets/popover/`), so its §18 demos show the actual SF Symbols,
/// fonts and native controls instead of CSS approximations.
///
/// Skipped in normal runs. To refresh the images:
///   TEST_RUNNER_RENDER_DOCS=1 xcodebuild test -project Tokenomics.xcodeproj \
///     -scheme Tokenomics -destination 'platform=macOS' \
///     -only-testing:TokenomicsTests/DocSnapshotTests
///
/// The images are transparent: the guide places them on its glass popover,
/// standing in for the system material, which can't be captured offscreen.
@MainActor
final class DocSnapshotTests: XCTestCase {

    private var preserved: PreservedDefaults?

    override func setUp() async throws {
        try await super.setUp()
        try XCTSkipUnless(ProcessInfo.processInfo.environment["RENDER_DOCS"] == "1",
                          "Set TEST_RUNNER_RENDER_DOCS=1 to render design-guide images")
        preserved = PreservedDefaults(keys: [
            "hasCompletedOnboarding", "pinnedProviders", "providerOrder", "hiddenProviders",
            "selectedTab", "providerVisibility", "textSize", SettingsService.colorModeKey, DemoModeService.userDefaultsKey,
            FeatureFlags.brandAggregationKey,
        ] + PreservedDefaults.notificationKeys)
        SettingsService.hasCompletedOnboarding = true
        SettingsService.selectedTab = .claude
        AppDefaults.store.removeObject(forKey: SettingsService.colorModeKey)
    }

    override func tearDown() async throws {
        preserved?.restore()
        preserved = nil
        try await super.tearDown()
    }

    private static let outputDir = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("docs/brand/assets/popover")

    /// The popover sets its own width (360/400 by provider count); pass `width`
    /// only for bare components. Lays the view out in an offscreen window, lets appear-animations
    /// (bar fill, confetti, the 🎉 pop) finish, then saves light + dark PNGs.
    private func render<V: View>(_ name: String, width: CGFloat? = nil, height: CGFloat? = nil,
                                 settle: TimeInterval = 2.0, _ view: @escaping () -> V) throws {
        try FileManager.default.createDirectory(at: Self.outputDir, withIntermediateDirectories: true)
        for (suffix, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
            let host = NSHostingView(rootView: view().frame(width: width, height: height))
            host.appearance = NSAppearance(named: appearance)
            let size = host.fittingSize
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                                  styleMask: .borderless, backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: appearance)
            window.isOpaque = false
            window.backgroundColor = .clear
            window.contentView = host
            host.frame = NSRect(origin: .zero, size: size)
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(settle))

            let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            try png.write(to: Self.outputDir.appendingPathComponent("\(name)-\(suffix).png"))
            window.orderOut(nil)
        }
    }

    private func demoViewModel() -> UsageViewModel {
        let viewModel = UsageViewModel()
        viewModel.demoModeEnabled = true
        viewModel.selectedTab = .claude
        return viewModel
    }

    func testRenderPopoverScreens() throws {
        let updater = UpdaterService()

        let home = demoViewModel()
        try render("home") { PopoverView(viewModel: home, updaterService: updater) }

        let settings = demoViewModel()
        settings.showSettings = true
        try render("settings") { PopoverView(viewModel: settings, updaterService: updater) }

        let connections = demoViewModel()
        connections.showAIConnections = true
        try render("ai-connections", height: 520) { PopoverView(viewModel: connections, updaterService: updater) }

        let notifications = demoViewModel()
        notifications.showNotifications = true
        try render("notifications") { PopoverView(viewModel: notifications, updaterService: updater) }

        let textSize = demoViewModel()
        textSize.showTextSize = true
        try render("text-size") { PopoverView(viewModel: textSize, updaterService: updater) }

        let color = demoViewModel()
        color.showColor = true
        try render("color") { PopoverView(viewModel: color, updaterService: updater) }

        AppDefaults.store.set(ColorMode.full.rawValue, forKey: SettingsService.colorModeKey)
        try render("home-full-color") { PopoverView(viewModel: home, updaterService: updater) }
        try render("settings-full-color") { PopoverView(viewModel: settings, updaterService: updater) }
        try render("ai-connections-full-color", height: 520) { PopoverView(viewModel: connections, updaterService: updater) }
    }

    func testRenderCelebration() throws {
        try render("celebration", width: 400, height: 280, settle: 3.5) {
            ResetCelebrationView(
                celebration: ResetCelebration(resets: [.init(providerId: .claude, windowLabel: "5-Hour Window")]),
                onDismiss: {}
            )
        }
    }

    // SF Symbols for §04 Iconography are exported as vector SVGs by
    // scripts/export-symbol-svgs.swift, not rendered here.
}
