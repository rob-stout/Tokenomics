import Foundation
@testable import Tokenomics

/// Unit tests run inside the app, which reads and writes `AppDefaults.store`.
/// Under tests that's already a throwaway store, separate from the real
/// settings (see `AppDefaults`). Wrapping a test in this still saves the given
/// keys, clears them for a clean start and puts the earlier values back, so
/// tests sharing one process can't leak settings into each other.
///
/// The file lock dates from when every test process shared the real settings;
/// it's harmless now and stays as a backstop.
final class PreservedDefaults {
    private let keys: [String]
    private var saved: [String: Any] = [:]
    private let lockFD: Int32

    init(keys: [String]) {
        self.keys = keys
        lockFD = open(NSTemporaryDirectory() + "tokenomics-tests-defaults.lock", O_CREAT | O_RDWR, 0o600)
        flock(lockFD, LOCK_EX)
        let defaults = AppDefaults.store
        for key in keys {
            if let value = defaults.object(forKey: key) { saved[key] = value }
            defaults.removeObject(forKey: key)
        }
    }

    func restore() {
        let defaults = AppDefaults.store
        for key in keys { defaults.set(saved[key], forKey: key) } // nil removes the key
        flock(lockFD, LOCK_UN)
        close(lockFD)
    }

    /// Keys notification tests write: per-provider alert config, which window
    /// alerts, the reset-celebration bookkeeping and the persisted alert states.
    static let notificationKeys: [String] =
        ProviderId.allCases.map { "notificationConfig_\($0.rawValue)" }
        + ["alertWindow", "exhaustedWindows", "pendingResetCelebrations", "notificationAlertStates"]
}
