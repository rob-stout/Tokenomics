import Foundation

/// Tells the real app apart from the unit-test host.
///
/// The unit tests run *inside* Tokenomics.app (it's their test host), with the
/// same bundle identifier as the copy the developer uses every day. Without
/// this switch a test run would read and write that copy's settings, poll with
/// its credentials and push data to its widgets and browser extension.
enum RuntimeEnvironment {

    /// True inside a test process. Computed on each call (it's cheap) so a
    /// test bundle loaded after launch is still noticed.
    static var isRunningTests: Bool {
        isTestProcess(
            environment: ProcessInfo.processInfo.environment,
            xcTestLoaded: NSClassFromString("XCTestCase") != nil
        )
    }

    /// XCTest sets the variable when it launches the app as a test host; the
    /// class check also catches a test bundle loaded some other way.
    static func isTestProcess(environment: [String: String], xcTestLoaded: Bool) -> Bool {
        environment["XCTestConfigurationFilePath"] != nil || xcTestLoaded
    }
}

/// The settings store every part of the app reads and writes.
///
/// Live this is `UserDefaults.standard`. In a test process it's a throwaway
/// store kept in a file under the temporary folder, so no test, even one that
/// forgets to clean up, can change the developer's real settings.
enum AppDefaults {
    // UserDefaults is documented as thread-safe by Apple.
    nonisolated(unsafe) static let store: UserDefaults =
        RuntimeEnvironment.isRunningTests ? makeTestStore() : .standard

    /// A suite name that is an absolute path makes cfprefsd keep the values in
    /// that file instead of `~/Library/Preferences`, so nothing is left in the
    /// user's preferences folder. Unique per process because parallel testing
    /// runs several test hosts at once.
    private static func makeTestStore() -> UserDefaults {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("TokenomicsTestDefaults-\(getpid())-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let suiteName = folder.appendingPathComponent("defaults").path
        guard let store = UserDefaults(suiteName: suiteName) else {
            // Falling back to .standard would quietly reach the real settings.
            preconditionFailure("Couldn't create the isolated test defaults at \(suiteName)")
        }
        store.removePersistentDomain(forName: suiteName)
        return store
    }
}
