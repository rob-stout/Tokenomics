import XCTest
@testable import Tokenomics

/// Guards the wall between the unit tests and the developer's real app.
///
/// The tests run inside Tokenomics.app, whose settings domain is the same one
/// the installed copy uses. If any of these fail, a test run can change real
/// settings or start the live app (polling, Sparkle, the browser bridge), so
/// stop and fix the isolation before running anything else.
///
/// Reads of `UserDefaults.standard` below are deliberate and read-only: they
/// look at the real domain to prove nothing reached it.
final class TestIsolationTests: XCTestCase {

    private var preserved: PreservedDefaults?

    override func tearDown() {
        preserved?.restore()
        preserved = nil
        super.tearDown()
    }

    func testProcessKnowsItIsATestHost() {
        XCTAssertTrue(RuntimeEnvironment.isRunningTests)
    }

    /// The entry point decides between the real app and the empty test host at
    /// launch, before the test bundle loads, using only this variable.
    func testLaunchTimeSignalIsPresent() {
        XCTAssertNotNil(
            ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"],
            "Without it the test host launches the full app"
        )
    }

    func testSettingsStoreIsNotTheRealDomain() {
        XCTAssertFalse(AppDefaults.store === UserDefaults.standard)
    }

    func testStoreWritesDoNotReachTheRealDomain() {
        let sentinel = "tokenomics.testIsolationSentinel"
        preserved = PreservedDefaults(keys: [sentinel])
        AppDefaults.store.set("written by a test", forKey: sentinel)
        XCTAssertEqual(AppDefaults.store.string(forKey: sentinel), "written by a test")
        XCTAssertNil(UserDefaults.standard.object(forKey: sentinel))
    }

    func testSettingsServiceWritesLandInTheIsolatedStore() {
        preserved = PreservedDefaults(keys: ["textSize"])
        let realBefore = UserDefaults.standard.object(forKey: "textSize") as? String
        let newValue: TextSize = realBefore == TextSize.large.rawValue ? .medium : .large

        SettingsService.textSize = newValue

        XCTAssertEqual(AppDefaults.store.string(forKey: "textSize"), newValue.rawValue)
        XCTAssertEqual(UserDefaults.standard.object(forKey: "textSize") as? String, realBefore)
    }
}
