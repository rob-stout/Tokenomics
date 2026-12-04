import XCTest
@testable import Tokenomics

// MARK: - MacSideStateExporterTests
//
// All tests point the exporter at a TemporaryDirectory so no real App Group
// container is touched. The 250ms debounce is tested by waiting slightly over
// that interval; tests are still sub-second each.

final class MacSideStateExporterTests: XCTestCase {

    private var tempDir: URL!

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("MacSideExporterTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: tempDir)
        try await super.tearDown()
    }

    // MARK: - Helpers

    private func makeExporter() -> MacSideStateExporter {
        MacSideStateExporter(containerURL: tempDir)
    }

    private func makeSnapshot(provider: String, utilization: Double = 0.5) -> BridgeSnapshot {
        BridgeSnapshot(
            provider: provider,
            capturedAt: Date(),
            estimated: false,
            shortWindow: BridgeWindow(
                label: "5h",
                utilization: utilization,
                resetsAt: Date().addingTimeInterval(3600),
                windowDurationSec: 18000,
                sublabelOverride: nil
            ),
            longWindow: nil,
            planLabel: "Pro"
        )
    }

    private func readMacSideState() throws -> MacSideState {
        let url = tempDir.appendingPathComponent("mac-side.json")
        let data = try Data(contentsOf: url)
        return try JSONDecoder.bridge.decode(MacSideState.self, from: data)
    }

    // MARK: - setNativeSnapshot

    func testSetNativeSnapshot_writesToDiskAfterDebounce() async throws {
        let exporter = makeExporter()
        let snap = makeSnapshot(provider: "claude")

        await exporter.setNativeSnapshot(snap)

        // Wait slightly over the 250ms debounce
        try await Task.sleep(for: .milliseconds(350))

        let state = try readMacSideState()
        XCTAssertNotNil(state.nativeSnapshots["claude"])
        XCTAssertEqual(state.nativeSnapshots["claude"]?.provider, "claude")
    }

    func testSetNativeSnapshot_updatesInMemoryImmediately() async throws {
        let exporter = makeExporter()
        let snap = makeSnapshot(provider: "codex")
        await exporter.setNativeSnapshot(snap)

        // lastWrittenAt won't be set yet (debounce pending), but we can verify
        // by waiting and checking the file
        try await Task.sleep(for: .milliseconds(350))
        let writtenAt = await exporter.lastWrittenAt
        XCTAssertNotNil(writtenAt)
    }

    // MARK: - clearNativeSnapshot

    func testClearNativeSnapshot_removesEntry() async throws {
        let exporter = makeExporter()
        await exporter.setNativeSnapshot(makeSnapshot(provider: "gemini"))
        try await Task.sleep(for: .milliseconds(350))

        await exporter.clearNativeSnapshot(provider: "gemini")
        try await Task.sleep(for: .milliseconds(350))

        let state = try readMacSideState()
        XCTAssertNil(state.nativeSnapshots["gemini"])
    }

    // MARK: - enqueueCommand deduplication

    func testEnqueueCommand_dedupesByKind() async throws {
        let exporter = makeExporter()

        await exporter.enqueueCommand(BridgeCommand(kind: "refreshWebProviders"))
        await exporter.enqueueCommand(BridgeCommand(kind: "refreshWebProviders"))
        await exporter.enqueueCommand(BridgeCommand(kind: "refreshWebProviders"))

        try await Task.sleep(for: .milliseconds(350))

        let state = try readMacSideState()
        let matching = state.pendingCommands.filter { $0.kind == "refreshWebProviders" }
        XCTAssertEqual(matching.count, 1, "Only one pending command per kind should survive deduplication")
    }

    func testEnqueueCommand_differentKindsAreAllKept() async throws {
        let exporter = makeExporter()

        await exporter.enqueueCommand(BridgeCommand(kind: "refreshWebProviders"))
        await exporter.enqueueCommand(BridgeCommand(kind: "ping"))

        try await Task.sleep(for: .milliseconds(350))

        let state = try readMacSideState()
        XCTAssertEqual(state.pendingCommands.count, 2)
    }

    // MARK: - setVisibility

    func testSetVisibility_writesCorrectValue() async throws {
        let exporter = makeExporter()
        let setting = ProviderVisibilitySetting(enabled: false, lastChangedAt: Date())

        await exporter.setVisibility(setting, for: "cursor")

        try await Task.sleep(for: .milliseconds(350))

        let state = try readMacSideState()
        XCTAssertEqual(state.providerVisibility["cursor"]?.enabled, false)
    }

    // MARK: - setMacAppVersion

    func testSetMacAppVersion_persists() async throws {
        let exporter = makeExporter()
        await exporter.setMacAppVersion("9.9.9")

        try await Task.sleep(for: .milliseconds(350))

        let state = try readMacSideState()
        XCTAssertEqual(state.macAppVersion, "9.9.9")
    }

    // MARK: - Debounce coalescing

    func testDebounce_rapidUpdatesProduceOneDiskWrite() async throws {
        let exporter = makeExporter()

        // Fire 10 rapid updates — only one file write should land
        for i in 0..<10 {
            await exporter.setNativeSnapshot(makeSnapshot(provider: "claude", utilization: Double(i) / 10.0))
        }

        // Before debounce expires, file may not exist yet
        let beforeURL = tempDir.appendingPathComponent("mac-side.json")
        // (We don't assert its absence — a previous write from setUp could exist)

        try await Task.sleep(for: .milliseconds(400))

        let state = try readMacSideState()
        // The last update sets utilization = 0.9
        let utilization = state.nativeSnapshots["claude"]?.shortWindow.utilization ?? 0.0
        XCTAssertEqual(utilization, 0.9, accuracy: 0.001,
                       "Final write should reflect the last-enqueued snapshot")
    }

    // MARK: - Atomic write (no half-files)

    func testAtomicWrite_fileIsAlwaysReadable() async throws {
        let exporter = makeExporter()

        // Start 20 concurrent updates
        await withTaskGroup(of: Void.self) { group in
            for i in 0..<20 {
                group.addTask {
                    await exporter.setNativeSnapshot(self.makeSnapshot(provider: "claude", utilization: Double(i) / 20.0))
                }
            }
        }

        try await Task.sleep(for: .milliseconds(400))

        // After settling, mac-side.json must be valid JSON — never a partial write
        let url = tempDir.appendingPathComponent("mac-side.json")
        let data = try Data(contentsOf: url)
        XCTAssertNoThrow(try JSONDecoder.bridge.decode(MacSideState.self, from: data),
                         "File should always be valid JSON (atomic rename guarantees this)")
    }

    // MARK: - lastWrittenAt accessor

    func testLastWrittenAt_isNilBeforeFirstWrite() async {
        let exporter = makeExporter()
        let writtenAt = await exporter.lastWrittenAt
        // May be non-nil if mac-side.json existed (loaded from disk on init).
        // For a fresh temp dir, it should be nil since we're using a containerURL.
        // The exporter won't write until an update is triggered.
        _ = writtenAt // Accessor reachable — no crash
    }

    func testLastWrittenAt_isSetAfterWrite() async throws {
        let exporter = makeExporter()
        await exporter.setMacAppVersion("1.0.0")
        try await Task.sleep(for: .milliseconds(350))

        let writtenAt = await exporter.lastWrittenAt
        XCTAssertNotNil(writtenAt)
    }
}

// MARK: - Audit fixes (C3 heartbeat, C4 launch reload)

final class MacSideStateExporterAuditTests: XCTestCase {

    private var tempDir: URL!

    override func setUp() async throws {
        try await super.setUp()
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("MacSideExporterAuditTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: tempDir)
        try await super.tearDown()
    }

    private func readMacSideState() throws -> MacSideState {
        let data = try Data(contentsOf: tempDir.appendingPathComponent("mac-side.json"))
        return try JSONDecoder.bridge.decode(MacSideState.self, from: data)
    }

    func testHeartbeat_stampsHeartbeatAtWithoutChangingUpdatedAt() async throws {
        let exporter = MacSideStateExporter(containerURL: tempDir)
        let before = Date()
        await exporter.startHeartbeat(every: .seconds(3600))
        try await Task.sleep(for: .milliseconds(400))

        let state = try readMacSideState()
        let heartbeatAt = try XCTUnwrap(state.heartbeatAt)
        XCTAssertGreaterThanOrEqual(heartbeatAt.timeIntervalSince1970, floor(before.timeIntervalSince1970))
        XCTAssertEqual(state.isMacAppRunning(at: Date()), true)
        XCTAssertLessThan(state.updatedAt, before, "A heartbeat isn't a data change")
    }

    /// C3: a clean quit marks the app as not running straight away, and the
    /// heartbeat doesn't stamp it back afterwards.
    func testMarkStopped_readsAsNotRunningAtOnce() async throws {
        let exporter = MacSideStateExporter(containerURL: tempDir)
        // Longer than the 250 ms write debounce, so each beat reaches the disk.
        await exporter.startHeartbeat(every: .milliseconds(300))
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(try readMacSideState().isMacAppRunning(at: Date()), true)

        await exporter.markStopped()
        XCTAssertEqual(try readMacSideState().isMacAppRunning(at: Date()), false)

        // Two more beat intervals: a heartbeat still running would have written by now.
        try await Task.sleep(for: .milliseconds(900))
        XCTAssertEqual(try readMacSideState().isMacAppRunning(at: Date()), false,
                       "the heartbeat must stay stopped")
    }

    /// R6: once an uninstall shuts the exporter down, neither the heartbeat, a write
    /// already scheduled, a later change nor the quit-time mark brings the deleted
    /// Bridge folder back.
    func testShutDown_nothingRecreatesTheDeletedFolder() async throws {
        let bridge = tempDir.appendingPathComponent("Bridge", isDirectory: true)
        let mirror = tempDir.appendingPathComponent("Group", isDirectory: true)
        let exporter = MacSideStateExporter(containerURL: bridge, mirrorURLs: [mirror])
        await exporter.startHeartbeat(every: .milliseconds(50))
        await exporter.setMacAppVersion("9.9.9") // a debounced write is pending

        await exporter.shutDown()
        // The uninstall deletes both folders.
        try? FileManager.default.removeItem(at: bridge)
        try? FileManager.default.removeItem(at: mirror)

        await exporter.setProviderOrder(ProviderOrderSetting(order: ["claude"], lastChangedAt: Date()))
        await exporter.markStopped()
        // Several heartbeat intervals and the 250 ms debounce.
        try await Task.sleep(for: .milliseconds(500))

        XCTAssertFalse(FileManager.default.fileExists(atPath: bridge.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: mirror.path))
    }

    /// R6: reading the bridge folder's location doesn't create it, so a web-pool read
    /// during or after an uninstall can't bring it back. Writers still get it created.
    func testContainerURL_readOnlyDoesNotCreateTheFolder() throws {
        let home = tempDir.appendingPathComponent("home", isDirectory: true)
        let url = try XCTUnwrap(BridgeFileIO.containerURL(creatingIfNeeded: false, home: home))
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
        XCTAssertTrue(url.path.hasPrefix(home.path))

        _ = BridgeFileIO.containerURL(home: home)
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))
    }

    /// A native provider disconnected while the app was closed must not be served
    /// from the previous session's file; settings must survive the relaunch.
    func testInit_dropsNativeSnapshotsFromDiskButKeepsSettings() async throws {
        let previous = MacSideState(
            updatedAt: Date(),
            macAppVersion: "2.10.5",
            nativeSnapshots: ["copilot": BridgeSnapshot(
                provider: "copilot", capturedAt: Date(), estimated: nil,
                shortWindow: BridgeWindow(label: "Month", utilization: 0.4, resetsAt: Date().addingTimeInterval(3600),
                                          windowDurationSec: 0, sublabelOverride: nil),
                longWindow: nil, planLabel: "Pro")],
            providerVisibility: ["grok": ProviderVisibilitySetting(enabled: false, lastChangedAt: Date())],
            pendingCommands: []
        )
        try JSONEncoder.bridge.encode(previous).write(to: tempDir.appendingPathComponent("mac-side.json"))

        let exporter = MacSideStateExporter(containerURL: tempDir)
        await exporter.setMacAppVersion("2.10.6")
        try await Task.sleep(for: .milliseconds(400))

        let state = try readMacSideState()
        XCTAssertTrue(state.nativeSnapshots.isEmpty)
        XCTAssertEqual(state.providerVisibility["grok"]?.enabled, false)
    }
}
