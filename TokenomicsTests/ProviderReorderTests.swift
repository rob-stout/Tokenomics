import XCTest
@testable import Tokenomics

/// B2: Cmd-drag on the per-tool tab bar (Group by Company off) passes a
/// position among the visible tabs. The full order also holds hidden and
/// unconnected ids, so using that position directly landed tabs in the wrong
/// slot and made some slots unreachable.
@MainActor
final class ProviderReorderTests: XCTestCase {

    // chatgpt and geminiConsumer aren't visible (not connected / hidden).
    private let order: [ProviderId] = [.claude, .chatgpt, .codex, .geminiConsumer, .gemini, .copilot]
    private let visible: [ProviderId] = [.claude, .codex, .gemini, .copilot]

    private func visibleProjection(_ order: [ProviderId]) -> [ProviderId] {
        order.filter(visible.contains)
    }

    /// Every drag from every slot to every other slot gives the plain array
    /// move among the visible tabs, and no id is lost or duplicated.
    func testEveryMove_matchesPlainMoveAmongVisibleTabs() throws {
        for provider in visible {
            for target in visible.indices {
                let from = try XCTUnwrap(visible.firstIndex(of: provider))
                let result = UsageViewModel.reorderedProviderOrder(
                    moving: provider, toVisibleIndex: target, visible: visible, order: order)
                if from == target {
                    XCTAssertNil(result)
                    continue
                }
                var expected = visible
                expected.insert(expected.remove(at: from), at: target)
                let newOrder = try XCTUnwrap(result)
                XCTAssertEqual(visibleProjection(newOrder), expected, "\(provider) → \(target)")
                XCTAssertEqual(Set(newOrder), Set(order))
                XCTAssertEqual(newOrder.count, order.count)
            }
        }
    }

    /// The round-1 reproduction: dragging Claude onto the last tab used to stick at slot 1.
    func testDragFirstToLast_reachesLastSlot() {
        let result = UsageViewModel.reorderedProviderOrder(
            moving: .claude, toVisibleIndex: 3, visible: visible, order: order)
        XCTAssertEqual(result.map(visibleProjection), [.codex, .gemini, .copilot, .claude])
    }

    func testOutOfRangeIndex_isNoOp() {
        XCTAssertNil(UsageViewModel.reorderedProviderOrder(
            moving: .claude, toVisibleIndex: 4, visible: visible, order: order))
    }
}
