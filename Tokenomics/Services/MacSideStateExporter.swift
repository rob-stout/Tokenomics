import Foundation
import os
import Darwin

// MARK: - MacSideStateExporter

/// Maintains the current Mac-side view of native provider state and writes it to
/// `mac-side.json` in the App Group container on a 250ms debounce.
///
/// All mutation methods are async and isolated to this actor. Rapid updates
/// coalesce to a single disk write.
///
/// Atomic write strategy: write to a `.tmp.<pid>` file, then rename into place.
/// The flock on `bridge.lock` prevents the bridge process from reading a
/// partially-written file when both parties are active simultaneously.
actor MacSideStateExporter {

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "MacSideStateExporter")

    // MARK: - Init

    /// - Parameters:
    ///   - containerURL: The Chromium bridge directory (primary; also where state is reloaded
    ///     from). Pass a temp directory in tests.
    ///   - mirrorURLs: Extra directories that get the same file — the App Group container,
    ///     because the sandboxed Safari extension can't read anywhere else.
    init(containerURL: URL? = BridgeFileIO.containerURL(), mirrorURLs: [URL] = []) {
        self.containerURL = containerURL
        self.mirrorURLs = mirrorURLs
        // Load existing mac-side.json on startup so settings and commands survive
        // relaunches. Native snapshots don't: the first poll after launch re-exports
        // every provider that's still connected, and one disconnected, signed out or
        // uninstalled while the app was closed would otherwise be served forever.
        var state = containerURL.flatMap(Self.readFromDisk(containerURL:)) ?? Self.emptyState()
        state.nativeSnapshots = [:]
        self.currentMacSideState = state
    }

    // MARK: - Public API

    /// Replaces or inserts a native provider snapshot by provider ID.
    func setNativeSnapshot(_ snapshot: BridgeSnapshot) async {
        currentMacSideState.nativeSnapshots[snapshot.provider] = snapshot
        currentMacSideState.updatedAt = Date()
        scheduleWrite()
    }

    /// Removes a native snapshot for the given provider ID string.
    func clearNativeSnapshot(provider: String) async {
        guard currentMacSideState.nativeSnapshots[provider] != nil else { return }
        currentMacSideState.nativeSnapshots.removeValue(forKey: provider)
        currentMacSideState.updatedAt = Date()
        scheduleWrite()
    }

    /// Updates the per-provider visibility setting.
    func setVisibility(_ visibility: ProviderVisibilitySetting, for providerId: String) async {
        currentMacSideState.providerVisibility[providerId] = visibility
        currentMacSideState.updatedAt = Date()
        scheduleWrite()
    }

    /// Updates the tab order the extension should follow (it adopts it only if newer than its own).
    func setProviderOrder(_ setting: ProviderOrderSetting) async {
        guard currentMacSideState.providerOrder != setting else { return }
        currentMacSideState.providerOrder = setting
        currentMacSideState.updatedAt = Date()
        scheduleWrite()
    }

    /// Enqueues a command for the extension, deduplicated by `kind`.
    /// Only one pending command of each `kind` is kept — newer enqueues replace older ones.
    func enqueueCommand(_ command: BridgeCommand) async {
        currentMacSideState.pendingCommands.removeAll { $0.kind == command.kind }
        currentMacSideState.pendingCommands.append(command)
        currentMacSideState.updatedAt = Date()
        scheduleWrite()
    }

    /// Updates the mac app version string embedded in state.
    func setMacAppVersion(_ version: String) async {
        currentMacSideState.macAppVersion = version
        currentMacSideState.updatedAt = Date()
        scheduleWrite()
    }

    /// Stamps `heartbeatAt` now and then every `interval` while the app runs, so the
    /// bridge hosts can tell a running menu-bar app from a file left behind after a quit.
    /// Idempotent. Call once at launch.
    func startHeartbeat(every interval: Duration = .seconds(60)) {
        guard heartbeatTask == nil else { return }
        heartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                // Weak so the loop ends once the exporter is gone, and never holds it
                // alive across the sleep.
                guard await self?.beat() != nil else { return }
                try? await Task.sleep(for: interval)
            }
        }
    }

    /// For a clean quit: stops the heartbeat and writes a heartbeat old enough that
    /// the bridge hosts report "not running" at once, not `heartbeatStaleAfter`
    /// later. Not nil: nil means "file predates heartbeats" and reads as unknown.
    /// Writes immediately, skipping the debounce, because the process is ending.
    func markStopped() async {
        heartbeatTask?.cancel()
        heartbeatTask = nil
        pendingWriteTask?.cancel()
        pendingWriteTask = nil
        currentMacSideState.heartbeatAt = Date(timeIntervalSince1970: 0)
        await performWrite()
    }

    /// For an uninstall: stops the heartbeat and any pending write, and turns every
    /// later write (including `markStopped`) into a no-op, because the uninstall is
    /// deleting the Bridge folder and the App Group copy and a write would recreate them.
    /// A write already running finishes first (actor isolation), so once this returns
    /// nothing more reaches disk. Permanent for this exporter.
    func shutDown() {
        isShutDown = true
        heartbeatTask?.cancel()
        heartbeatTask = nil
        pendingWriteTask?.cancel()
        pendingWriteTask = nil
    }

    /// The timestamp of the last successful disk write. Useful for diagnostics.
    var lastWrittenAt: Date? { _lastWrittenAt }

    // MARK: - Private

    private let containerURL: URL?
    private let mirrorURLs: [URL]
    private var currentMacSideState: MacSideState
    private var _lastWrittenAt: Date?
    private var pendingWriteTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var isShutDown = false

    /// Doesn't touch `updatedAt`: that records data changes, the heartbeat only liveness.
    private func beat() {
        currentMacSideState.heartbeatAt = Date()
        scheduleWrite()
    }

    private func scheduleWrite() {
        guard !isShutDown else { return }
        pendingWriteTask?.cancel()
        pendingWriteTask = Task {
            // 250ms debounce — rapid updates coalesce to one write
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            await self.performWrite()
        }
    }

    private func performWrite() async {
        guard !isShutDown else { return }
        guard let container = containerURL else {
            Self.log.warning("No bridge directory — skipping mac-side.json write")
            return
        }

        let state = currentMacSideState
        let data: Data
        do {
            data = try JSONEncoder.bridge.encode(state)
        } catch {
            Self.log.error("Failed to encode MacSideState: \(error)")
            return
        }

        if write(data, to: container) { _lastWrittenAt = Date() }
        for mirror in mirrorURLs { write(data, to: mirror) }
    }

    @discardableResult
    private func write(_ data: Data, to container: URL) -> Bool {
        try? FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
        let lockPath = container.appendingPathComponent("bridge.lock").path
        let lockFD = open(lockPath, O_RDWR | O_CREAT, 0o666)
        guard lockFD >= 0 else {
            Self.log.error("Failed to open bridge.lock: errno \(errno)")
            return false
        }
        defer {
            flock(lockFD, LOCK_UN)
            close(lockFD)
        }

        guard flock(lockFD, LOCK_EX) == 0 else {
            Self.log.error("flock acquire failed: errno \(errno)")
            return false
        }

        let pid = ProcessInfo.processInfo.processIdentifier
        let tmpURL = container.appendingPathComponent("mac-side.json.tmp.\(pid)")
        let destURL = container.appendingPathComponent("mac-side.json")

        do {
            try data.write(to: tmpURL, options: .atomic)
        } catch {
            Self.log.error("Failed to write mac-side.json tmp: \(error)")
            return false
        }

        let result = rename(tmpURL.path, destURL.path)
        if result == 0 {
            Self.log.debug("mac-side.json written (\(data.count) bytes)")
            return true
        }
        Self.log.error("rename mac-side.json failed: errno \(errno)")
        try? FileManager.default.removeItem(at: tmpURL)
        return false
    }

    // MARK: - Helpers

    private static func emptyState() -> MacSideState {
        MacSideState(
            updatedAt: .distantPast,
            macAppVersion: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0",
            nativeSnapshots: [:],
            providerVisibility: [:],
            pendingCommands: []
        )
    }

    private static func readFromDisk(containerURL: URL) -> MacSideState? {
        let url = containerURL.appendingPathComponent("mac-side.json")
        guard let data = try? Data(contentsOf: url) else { return nil }
        do {
            return try JSONDecoder.bridge.decode(MacSideState.self, from: data)
        } catch {
            log.error("Failed to decode mac-side.json: \(error)")
            return nil
        }
    }
}
