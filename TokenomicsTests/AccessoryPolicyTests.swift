import AppKit
import XCTest
@testable import Tokenomics

/// Closing Onboarding or Uninstall only drops the Dock icon and menu bar when
/// no other main window is still open.
@MainActor
final class AccessoryPolicyTests: XCTestCase {

    /// Off screen, so ordering it in doesn't flash anything.
    private func window(_ style: NSWindow.StyleMask, visible: Bool, panel: Bool = false) -> NSWindow {
        let frame = NSRect(x: -10_000, y: -10_000, width: 100, height: 100)
        let window = panel
            ? NSPanel(contentRect: frame, styleMask: style, backing: .buffered, defer: true)
            : NSWindow(contentRect: frame, styleMask: style, backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        if visible { window.orderFrontRegardless() }
        addTeardownBlock { window.orderOut(nil) }
        return window
    }

    func testNoWindowsMeansAccessory() {
        XCTAssertFalse(AccessoryPolicy.anotherMainWindowOpen(in: []))
    }

    func testAClosedWindowDoesntCount() {
        XCTAssertFalse(AccessoryPolicy.anotherMainWindowOpen(in: [window(.titled, visible: false)]))
    }

    func testAnOpenWindowKeepsTheDockIcon() {
        XCTAssertTrue(AccessoryPolicy.anotherMainWindowOpen(in: [window(.titled, visible: true)]))
    }

    func testThePopoverPanelDoesntCount() {
        let popover = window([.borderless, .nonactivatingPanel], visible: true, panel: true)
        XCTAssertFalse(AccessoryPolicy.anotherMainWindowOpen(in: [popover]))
    }
}

/// C3 (app side): when a quit may stamp the bridge as stopped.
final class BridgeStopOnQuitTests: XCTestCase {

    func testCleanQuit_marksStopped() {
        XCTAssertTrue(AppDelegate.shouldMarkBridgeStopped(isRunningTests: false, uninstallPhase: .confirming))
    }

    /// The uninstall deletes the Bridge folder; a write would recreate it.
    func testQuitDuringOrAfterUninstall_leavesBridgeAlone() {
        XCTAssertFalse(AppDelegate.shouldMarkBridgeStopped(isRunningTests: false, uninstallPhase: .working(checked: 0)))
        XCTAssertFalse(AppDelegate.shouldMarkBridgeStopped(isRunningTests: false, uninstallPhase: .done(appTrashed: true)))
    }

    func testUnderTests_leavesBridgeAlone() {
        XCTAssertFalse(AppDelegate.shouldMarkBridgeStopped(isRunningTests: true, uninstallPhase: .confirming))
    }
}
