import XCTest
@testable import Tokenomics

/// B7: `tokenomics://open` (a widget tap) routes to the popover.
final class DeepLinkRouteTests: XCTestCase {

    private func route(_ string: String) -> DeepLinkRoute? {
        URL(string: string).flatMap(DeepLinkRoute.init(url:))
    }

    func testKnownHosts() {
        XCTAssertEqual(route("tokenomics://open"), .openPopover)
        XCTAssertEqual(route("tokenomics://refresh"), .refresh)
        XCTAssertEqual(route("tokenomics://share"), .share)
    }

    func testUnknownHostOrOtherScheme_isIgnored() {
        XCTAssertNil(route("tokenomics://delete-everything"))
        XCTAssertNil(route("https://open"))
        XCTAssertNil(route("tokenomics:"))
    }
}

/// B6: refreshes from the widget, links, Shortcuts and ⌘R are spaced out so
/// quick repeat taps can't hammer the Claude API.
final class RefreshThrottleTests: XCTestCase {

    private let start = Date(timeIntervalSince1970: 1_000_000)

    func testFirstRequest_isAllowed() {
        XCTAssertTrue(RefreshThrottle.allows(lastRefresh: nil, now: start, isRefreshing: false))
    }

    func testRequestWhileRefreshing_isDropped() {
        XCTAssertFalse(RefreshThrottle.allows(lastRefresh: nil, now: start, isRefreshing: true))
    }

    func testRequestInsideGap_isDropped() {
        XCTAssertFalse(RefreshThrottle.allows(
            lastRefresh: start, now: start.addingTimeInterval(1), isRefreshing: false))
        XCTAssertFalse(RefreshThrottle.allows(
            lastRefresh: start, now: start.addingTimeInterval(RefreshThrottle.minimumGap - 1), isRefreshing: false))
    }

    func testRequestAfterGap_isAllowed() {
        XCTAssertTrue(RefreshThrottle.allows(
            lastRefresh: start, now: start.addingTimeInterval(RefreshThrottle.minimumGap), isRefreshing: false))
    }

    /// Two quick requests through the real gate: only the first posts.
    @MainActor
    func testRequestRefresh_postsOncePerGap() {
        let previousCheck = RefreshThrottle.isRefreshInProgress
        defer { RefreshThrottle.isRefreshInProgress = previousCheck }
        RefreshThrottle.isRefreshInProgress = { false }

        var posts = 0
        let observer = NotificationCenter.default.addObserver(
            forName: .tokenomicsBridgeRefreshRequested, object: nil, queue: nil) { _ in posts += 1 }
        defer { NotificationCenter.default.removeObserver(observer) }

        // Far in the future so an earlier refresh in this process can't interfere.
        let now = Date().addingTimeInterval(10 * 365 * 24 * 3600)
        XCTAssertTrue(RefreshThrottle.requestRefresh(now: now))
        XCTAssertFalse(RefreshThrottle.requestRefresh(now: now.addingTimeInterval(2)))
        XCTAssertEqual(posts, 1)
    }
}
