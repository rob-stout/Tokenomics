import AppKit
import SwiftUI
import XCTest
@testable import Tokenomics

/// Settings › Color: the shades come from design-tokens/tokens.json; these check they reach the screen.
@MainActor
final class ColorModeTests: XCTestCase {

    private var preserved: PreservedDefaults?

    override func setUp() async throws {
        try await super.setUp()
        preserved = PreservedDefaults(keys: [SettingsService.colorModeKey])
    }

    override func tearDown() async throws {
        preserved?.restore()
        try await super.tearDown()
    }

    func testBarFollowsTheMode() throws {
        for (scheme, transparent) in [(ColorScheme.light, 0.25), (.dark, 0.40)] {
            var environment = EnvironmentValues()
            environment.colorScheme = scheme
            let appearance = try XCTUnwrap(NSAppearance(named: scheme == .dark ? .darkAqua : .aqua))
            appearance.performAsCurrentDrawingAppearance {
                XCTAssertEqual(components(Tokens.Popover.barFill.resolve(in: environment)).alpha, transparent, accuracy: 0.01)
                environment.tokenomicsColorMode = .full
                let brand = components(Tokens.Popover.barFill.resolve(in: environment))
                XCTAssertEqual(brand.alpha, 1)
                XCTAssertEqual(brand.red, scheme == .dark ? 0x75 / 255 : 0x2F / 255, accuracy: 0.01)
            }
        }
    }

    func testTransparentRingsAreTintedByMacOSAndUseTheChosenOpacities() throws {
        for (isDark, outer, inner) in [(false, 0.30, 0.50), (true, 0.40, 0.60)] {
            let image = rings(isDark: isDark, isFullColor: false)
            XCTAssertTrue(image.isTemplate)
            // The fill sits on the 15% track.
            XCTAssertEqual(try pixel(in: image, radius: 9).alpha, outer + (1 - outer) * 0.15, accuracy: 0.02)
            XCTAssertEqual(try pixel(in: image, radius: 5.5).alpha, inner + (1 - inner) * 0.15, accuracy: 0.02)
        }
    }

    func testFullColorRingsKeepTheirOwnColors() throws {
        for (isDark, outer, inner) in [(false, 0x56, 0x2F), (true, 0x33, 0x75)] {
            let image = rings(isDark: isDark, isFullColor: true)
            XCTAssertFalse(image.isTemplate)
            XCTAssertEqual(try pixel(in: image, radius: 9).red, Double(outer) / 255, accuracy: 0.03)
            XCTAssertEqual(try pixel(in: image, radius: 5.5).red, Double(inner) / 255, accuracy: 0.03)
        }
    }

    func testUnknownStoredValueFallsBackToTransparent() {
        XCTAssertNil(ColorMode(rawValue: "bogus-value-from-future"))
        XCTAssertEqual(EnvironmentValues().tokenomicsColorMode, .transparent)
    }

    private func rings(isDark: Bool, isFullColor: Bool) -> NSImage {
        MenuBarRingsRenderer.image(fiveHourFraction: 1, sevenDayFraction: 1, fiveHourPace: 0, sevenDayPace: 0,
                                   colors: .init(isDark: isDark, isFullColor: isFullColor))
    }

    /// The pixel `radius` points right of the rings' center.
    private func pixel(in image: NSImage, radius: Double) throws -> (red: Double, alpha: Double) {
        let bitmap = try XCTUnwrap(image.representations.first as? NSBitmapImageRep)
        let color = try XCTUnwrap(bitmap.colorAt(x: Int((11 + radius) * 2), y: 22))
        return (color.redComponent, color.alphaComponent)
    }

    private func components(_ color: Color) -> (red: Double, alpha: Double) {
        let resolved = NSColor(color).usingColorSpace(.sRGB) ?? .clear
        return (resolved.redComponent, resolved.alphaComponent)
    }
}
