import AppKit
import Network
import os

/// Tells the view model when the Mac wakes from sleep and when the network comes back.
///
/// Without these, the first poll after wake often ran before Wi-Fi rejoined, failed, and
/// the next attempt was up to 15 minutes away (idle mode), so last night's numbers sat
/// on screen labelled as current (audit A2-5).
@MainActor
final class SystemEventMonitor {
    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "SystemEventMonitor")

    private let onWake: @MainActor () -> Void
    private let onNetworkRestored: @MainActor () -> Void
    private var wakeObserver: NSObjectProtocol?
    private let pathMonitor = NWPathMonitor()
    private var lastPathSatisfied: Bool?

    init(onWake: @escaping @MainActor () -> Void, onNetworkRestored: @escaping @MainActor () -> Void) {
        self.onWake = onWake
        self.onNetworkRestored = onNetworkRestored
    }

    func start() {
        guard wakeObserver == nil else { return }
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                Self.log.info("Woke from sleep")
                self?.onWake()
            }
        }
        pathMonitor.pathUpdateHandler = { [weak self] path in
            let satisfied = path.status == .satisfied
            Task { @MainActor in self?.pathChanged(satisfied: satisfied) }
        }
        pathMonitor.start(queue: DispatchQueue(label: "com.robstout.tokenomics.network-path", qos: .utility))
    }

    func stop() {
        if let wakeObserver { NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver) }
        wakeObserver = nil
        pathMonitor.cancel()
    }

    private func pathChanged(satisfied: Bool) {
        defer { lastPathSatisfied = satisfied }
        guard Self.isRestored(previous: lastPathSatisfied, current: satisfied) else { return }
        Self.log.info("Network is back")
        onNetworkRestored()
    }

    /// Only a change from offline to online counts. The first report after `start()`
    /// says nothing new, and online → online is just an interface change.
    nonisolated static func isRestored(previous: Bool?, current: Bool) -> Bool {
        previous == false && current
    }
}
