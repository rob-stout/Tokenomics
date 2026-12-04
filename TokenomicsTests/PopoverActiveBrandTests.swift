import XCTest
@testable import Tokenomics

/// B3: after the open brand's tools are hidden, the popover falls back to
/// the first remaining brand instead of "Connect a provider".
@MainActor
final class PopoverActiveBrandTests: XCTestCase {

    func testSelectedNoLongerEnabled_fallsBackToFirst() {
        XCTAssertEqual(PopoverView.activeBrand(selected: .google, enabled: [.anthropic, .openai]), .anthropic)
    }

    func testSelectedStillEnabled_isKept() {
        XCTAssertEqual(PopoverView.activeBrand(selected: .openai, enabled: [.anthropic, .openai]), .openai)
    }

    func testNothingSelected_usesFirst_andNothingEnabled_isNil() {
        XCTAssertEqual(PopoverView.activeBrand(selected: nil, enabled: [.openai]), .openai)
        XCTAssertNil(PopoverView.activeBrand(selected: .openai, enabled: []))
    }
}
