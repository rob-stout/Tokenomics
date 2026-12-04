import XCTest
@testable import Tokenomics

// MARK: - Helpers

private func makeDate(_ isoString: String) -> Date {
    let formatter = ISO8601DateFormatter()
    return formatter.date(from: isoString)!
}

private func makeSnapshot(provider: String, capturedAt: Date) -> BridgeSnapshot {
    BridgeSnapshot(
        provider: provider,
        capturedAt: capturedAt,
        estimated: false,
        shortWindow: BridgeWindow(
            label: "5h",
            utilization: 0.5,
            resetsAt: capturedAt.addingTimeInterval(3600),
            windowDurationSec: 18000,
            sublabelOverride: nil
        ),
        longWindow: nil,
        planLabel: "Pro"
    )
}

private func makeRequest(
    snapshots: [BridgeSnapshot] = [],
    settings: BridgeSettings? = nil,
    schemaVersion: Int = 1
) -> BridgeRequest {
    BridgeRequest(
        schemaVersion: schemaVersion,
        envelopeSentAt: Date(),
        extensionId: "test-ext",
        snapshots: snapshots,
        settings: settings,
        requestedActions: nil
    )
}

private func makeExtState(
    snapshots: [String: BridgeSnapshot] = [:],
    visibility: [String: ProviderVisibilitySetting] = [:],
    updatedAt: Date = Date()
) -> ExtSideState {
    ExtSideState(updatedAt: updatedAt, snapshots: snapshots, providerVisibility: visibility)
}

private func makeMacState(
    nativeSnapshots: [String: BridgeSnapshot] = [:],
    visibility: [String: ProviderVisibilitySetting] = [:],
    commands: [BridgeCommand] = [],
    version: String = "2.9.0"
) -> MacSideState {
    MacSideState(
        updatedAt: Date(),
        macAppVersion: version,
        nativeSnapshots: nativeSnapshots,
        providerVisibility: visibility,
        pendingCommands: commands
    )
}

// MARK: - BridgeCoreTests

final class BridgeCoreTests: XCTestCase {

    // MARK: NMH Framing

    /// Test 1: framing round-trip — encode then decode returns the original payload.
    func testFramingRoundTrip() throws {
        let original = Data(#"{"ok":true}"#.utf8)
        let frame = BridgeFraming.encode(jsonData: original)
        let decoded = try BridgeFraming.decode(from: frame)
        XCTAssertEqual(decoded, original)
    }

    /// Test 2: declared length > 64 KB is rejected before reading the body.
    func testFramingRejectsOversizedMessage() {
        // Craft a 4-byte header that declares 70 KB (70 * 1024 = 71680).
        let oversized: UInt32 = 71_680
        var little = oversized.littleEndian
        let header = Data(bytes: &little, count: 4)

        XCTAssertThrowsError(try BridgeFraming.parseLength(from: header)) { error in
            guard case BridgeFraming.FramingError.messageTooLarge(let declared, _) = error else {
                return XCTFail("expected messageTooLarge, got \(error)")
            }
            XCTAssertEqual(declared, 71_680)
        }
    }

    /// Test 3: decode on a buffer with fewer than 4 bytes reports EOF cleanly.
    func testFramingHandlesEmptyBuffer() {
        XCTAssertThrowsError(try BridgeFraming.decode(from: Data())) { error in
            guard case BridgeFraming.FramingError.unexpectedEOF = error else {
                return XCTFail("expected unexpectedEOF, got \(error)")
            }
        }
    }

    // MARK: BridgeMerger — snapshot merging

    /// Test 4: incoming snapshot with later capturedAt replaces existing.
    func testMergerSnapshotIncomingNewerWins() {
        let t0 = makeDate("2026-05-14T10:00:00Z")
        let t1 = makeDate("2026-05-14T11:00:00Z")

        let existing = makeExtState(snapshots: ["midjourney": makeSnapshot(provider: "midjourney", capturedAt: t0)])
        let request = makeRequest(snapshots: [makeSnapshot(provider: "midjourney", capturedAt: t1)])

        let merged = BridgeMerger.merge(existing: existing, request: request)
        XCTAssertEqual(merged.snapshots["midjourney"]?.capturedAt, t1)
    }

    /// Test 5: existing snapshot with later capturedAt is preserved when incoming is older.
    func testMergerSnapshotExistingNewerWins() {
        let t0 = makeDate("2026-05-14T10:00:00Z")
        let t1 = makeDate("2026-05-14T11:00:00Z")

        let existing = makeExtState(snapshots: ["midjourney": makeSnapshot(provider: "midjourney", capturedAt: t1)])
        let request = makeRequest(snapshots: [makeSnapshot(provider: "midjourney", capturedAt: t0)])

        let merged = BridgeMerger.merge(existing: existing, request: request)
        XCTAssertEqual(merged.snapshots["midjourney"]?.capturedAt, t1)
    }

    // MARK: BridgeMerger — settings merging

    /// Test 6a: incoming visibility setting with later lastChangedAt wins.
    func testMergerSettingsIncomingNewerWins() {
        let t0 = makeDate("2026-05-14T09:00:00Z")
        let t1 = makeDate("2026-05-14T10:00:00Z")

        let existing = makeExtState(visibility: ["claude": ProviderVisibilitySetting(enabled: true, lastChangedAt: t0)])
        let incomingSettings = BridgeSettings(providerVisibility: [
            "claude": ProviderVisibilitySetting(enabled: false, lastChangedAt: t1)
        ])
        let request = makeRequest(settings: incomingSettings)

        let merged = BridgeMerger.merge(existing: existing, request: request)
        XCTAssertEqual(merged.providerVisibility["claude"]?.enabled, false)
        XCTAssertEqual(merged.providerVisibility["claude"]?.lastChangedAt, t1)
    }

    /// Test 6b: existing visibility setting with later lastChangedAt is preserved.
    func testMergerSettingsExistingNewerWins() {
        let t0 = makeDate("2026-05-14T09:00:00Z")
        let t1 = makeDate("2026-05-14T10:00:00Z")

        let existing = makeExtState(visibility: ["claude": ProviderVisibilitySetting(enabled: false, lastChangedAt: t1)])
        let incomingSettings = BridgeSettings(providerVisibility: [
            "claude": ProviderVisibilitySetting(enabled: true, lastChangedAt: t0)
        ])
        let request = makeRequest(settings: incomingSettings)

        let merged = BridgeMerger.merge(existing: existing, request: request)
        XCTAssertEqual(merged.providerVisibility["claude"]?.enabled, false)
    }

    /// Test 7: merge with nil existing state (missing ext-side.json) starts from empty.
    func testMergerHandlesMissingExistingFile() {
        let t0 = makeDate("2026-05-14T12:00:00Z")
        let request = makeRequest(snapshots: [makeSnapshot(provider: "codex", capturedAt: t0)])

        let merged = BridgeMerger.merge(existing: nil, request: request)
        XCTAssertEqual(merged.snapshots.count, 1)
        XCTAssertNotNil(merged.snapshots["codex"])
    }

    /// Test 8: providers not mentioned in the request are preserved unchanged.
    func testMergerPreservesUnrelatedProviders() {
        let t0 = makeDate("2026-05-14T12:00:00Z")
        let t1 = makeDate("2026-05-14T13:00:00Z")

        let existing = makeExtState(snapshots: [
            "claude": makeSnapshot(provider: "claude", capturedAt: t0),
            "midjourney": makeSnapshot(provider: "midjourney", capturedAt: t0)
        ])
        // Incoming touches only "claude".
        let request = makeRequest(snapshots: [makeSnapshot(provider: "claude", capturedAt: t1)])

        let merged = BridgeMerger.merge(existing: existing, request: request)
        XCTAssertNotNil(merged.snapshots["midjourney"], "unrelated provider should be preserved")
        XCTAssertEqual(merged.snapshots["claude"]?.capturedAt, t1)
    }

    // MARK: BridgeResponseComposer

    /// Test 9: composer pulls nativeSnapshots and pendingCommands from MacSideState.
    func testComposerPullsMacSideData() {
        let t0 = makeDate("2026-05-14T15:00:00Z")
        let macSide = makeMacState(
            nativeSnapshots: ["codex": makeSnapshot(provider: "codex", capturedAt: t0)],
            commands: [BridgeCommand(kind: "refreshWebProviders", issuedAt: t0)]
        )
        let request = makeRequest()
        let response = BridgeResponseComposer.compose(macSide: macSide, request: request, macAppVersion: "2.9.0", now: t0.addingTimeInterval(30))

        XCTAssertTrue(response.ok)
        XCTAssertEqual(response.nativeSnapshots.count, 1)
        XCTAssertEqual(response.nativeSnapshots.first?.provider, "codex")
        XCTAssertEqual(response.commands.count, 1)
        XCTAssertEqual(response.commands.first?.kind, "refreshWebProviders")
        XCTAssertEqual(response.macAppVersion, "2.9.0")
    }

    /// A command is handed out only while it's fresh, and never without a date —
    /// a command left in mac-side.json used to be re-sent on every exchange (refresh loop).
    func testComposerDropsStaleAndUndatedCommands() {
        let t0 = makeDate("2026-11-30T22:00:00Z")
        let macSide = makeMacState(nativeSnapshots: [:], commands: [
            BridgeCommand(kind: "refreshWebProviders", issuedAt: t0),
            BridgeCommand(kind: "ping"),
        ])
        let fresh = BridgeResponseComposer.compose(macSide: macSide, request: makeRequest(), macAppVersion: "2.10.5", now: t0.addingTimeInterval(60))
        XCTAssertEqual(fresh.commands.map(\.kind), ["refreshWebProviders"])
        let stale = BridgeResponseComposer.compose(macSide: macSide, request: makeRequest(), macAppVersion: "2.10.5", now: t0.addingTimeInterval(6 * 60))
        XCTAssertTrue(stale.commands.isEmpty)
    }

    /// Test 10: composer with nil mac-side returns empty nativeSnapshots and commands.
    func testComposerHandlesMissingMacSide() {
        let request = makeRequest()
        let response = BridgeResponseComposer.compose(macSide: nil, request: request, macAppVersion: "unknown")

        XCTAssertTrue(response.ok)
        XCTAssertTrue(response.nativeSnapshots.isEmpty)
        XCTAssertTrue(response.commands.isEmpty)
        XCTAssertNil(response.settings)
    }
}

// MARK: - Audit fixes: clear, schema version, cross-version files

final class BridgeCoreAuditFixTests: XCTestCase {

    // MARK: CD2-2 — "Stop reading and delete my data"

    func testClearWebSnapshotsEmptiesExtSide() {
        let t0 = makeDate("2026-12-04T10:00:00Z")
        let visibility = ["grok": ProviderVisibilitySetting(enabled: false, lastChangedAt: t0)]
        let existing = makeExtState(
            snapshots: ["chatgpt": makeSnapshot(provider: "chatgpt", capturedAt: t0)],
            visibility: visibility
        )
        var request = makeRequest(snapshots: [makeSnapshot(provider: "grok", capturedAt: t0.addingTimeInterval(60))])
        request.clearWebSnapshots = true

        let merged = BridgeMerger.merge(existing: existing, request: request, now: t0)

        XCTAssertTrue(merged.snapshots.isEmpty, "Existing readings and any that rode along are dropped")
        XCTAssertEqual(merged.providerVisibility["grok"]?.enabled, false, "Settings aren't usage data; they stay")
    }

    func testRequestWithoutClearFlagKeepsSnapshots() {
        let t0 = makeDate("2026-12-04T10:00:00Z")
        let existing = makeExtState(snapshots: ["chatgpt": makeSnapshot(provider: "chatgpt", capturedAt: t0)])
        let merged = BridgeMerger.merge(existing: existing, request: makeRequest(), now: t0)
        XCTAssertEqual(Array(merged.snapshots.keys), ["chatgpt"])
    }

    // MARK: CD2-4 — schema version

    func testAdditiveNewerSchemaRequestIsAccepted() throws {
        let json = """
        {"schemaVersion":2,"envelopeSentAt":"2026-12-04T10:00:00.000Z","extensionId":"x",
         "snapshots":[],"someFutureField":{"a":1}}
        """
        let request = try BridgeRequestDecoder.decode(Data(json.utf8)).get()
        XCTAssertEqual(request.schemaVersion, 2)
    }

    func testUndecodableNewerSchemaGivesAClearReason() {
        let json = #"{"schemaVersion":3,"envelope":"renamed"}"#
        guard case .failure(let failure) = BridgeRequestDecoder.decode(Data(json.utf8)) else {
            return XCTFail("A newer request that doesn't decode must be refused")
        }
        XCTAssertEqual(failure, .unsupportedSchema(3))
        XCTAssertTrue(failure.message.contains("update the Mac app"), failure.message)
    }

    func testUndecodableCurrentSchemaIsADecodeFailure() {
        guard case .failure(let failure) = BridgeRequestDecoder.decode(Data(#"{"schemaVersion":1}"#.utf8)) else {
            return XCTFail("Missing required fields must fail")
        }
        XCTAssertTrue(failure.message.hasPrefix("decode failed:"), failure.message)
    }

    // MARK: CD2-5 — files written by the previous release, and one bad entry

    /// ext-side.json and mac-side.json as 2.10.5 / Safari 1.1.5 write them.
    func testDecodesPreviousReleaseFiles() throws {
        let extSide = """
        {"updatedAt":"2026-12-04T10:00:00Z",
         "snapshots":{"chatgpt":{"provider":"chatgpt","capturedAt":"2026-12-04T09:59:00Z","estimated":false,"planLabel":"Plus",
           "shortWindow":{"label":"3h","utilization":0.2,"resetsAt":"2026-12-04T12:00:00Z","windowDurationSec":10800,"sublabelOverride":null},
           "longWindow":null}},
         "providerVisibility":{"grok":{"enabled":false,"lastChangedAt":"2026-12-01T00:00:00Z"}},
         "providerOrder":{"order":["claude","chatgpt"],"lastChangedAt":"1970-01-01T00:00:00Z"}}
        """
        let macSide = """
        {"updatedAt":"2026-12-04T10:00:00Z","macAppVersion":"2.10.5",
         "nativeSnapshots":{"codex":{"provider":"codex","capturedAt":"2026-12-04T09:58:00Z","planLabel":"Plus",
           "shortWindow":{"label":"5h","utilization":0.3,"resetsAt":"2026-12-04T14:00:00Z","windowDurationSec":18000},
           "longWindow":null}},
         "providerVisibility":{},"pendingCommands":[{"kind":"refreshWebProviders","issuedAt":"2026-12-04T09:59:30Z"}]}
        """
        let ext = try JSONDecoder.bridge.decode(ExtSideState.self, from: Data(extSide.utf8))
        XCTAssertEqual(Array(ext.snapshots.keys), ["chatgpt"])
        XCTAssertEqual(ext.providerOrder?.order, ["claude", "chatgpt"])
        let mac = try JSONDecoder.bridge.decode(MacSideState.self, from: Data(macSide.utf8))
        XCTAssertEqual(Array(mac.nativeSnapshots.keys), ["codex"])
        XCTAssertEqual(mac.pendingCommands.first?.kind, "refreshWebProviders")
    }

    func testOneUnreadableSnapshotInAFileKeepsTheOthers() throws {
        let extSide = """
        {"updatedAt":"2026-12-04T10:00:00Z","providerVisibility":{},
         "snapshots":{
          "chatgpt":{"provider":"chatgpt","capturedAt":"2026-12-04T09:59:00Z","planLabel":"Plus",
            "shortWindow":{"label":"3h","utilization":0.2,"resetsAt":"2026-12-04T12:00:00Z","windowDurationSec":10800},"longWindow":null},
          "grok":{"provider":"grok","capturedAt":"2026-12-04T09:59:00Z","planLabel":"Free",
            "shortWindow":{"label":"2h","futureShape":true},"longWindow":null}}}
        """
        let ext = try JSONDecoder.bridge.decode(ExtSideState.self, from: Data(extSide.utf8))
        XCTAssertEqual(Array(ext.snapshots.keys), ["chatgpt"])
    }
}

// MARK: - Mac app liveness (C3)

final class BridgeLivenessTests: XCTestCase {

    private func macState(heartbeatAt: Date?) -> MacSideState {
        var state = makeMacState(nativeSnapshots: ["codex": makeSnapshot(provider: "codex", capturedAt: makeDate("2026-12-04T09:00:00Z"))])
        state.heartbeatAt = heartbeatAt
        return state
    }

    func testComposeReportsMacNotRunningWhenHeartbeatStale() {
        let now = makeDate("2026-12-04T10:00:00Z")
        let macSide = macState(heartbeatAt: now.addingTimeInterval(-MacSideState.heartbeatStaleAfter - 1))
        let response = BridgeResponseComposer.compose(macSide: macSide, request: makeRequest(), macAppVersion: "2.10.6", now: now)

        XCTAssertTrue(response.ok, "The exchange itself worked; ext-side.json was written")
        XCTAssertEqual(response.macAppRunning, false)
        XCTAssertTrue(response.nativeSnapshots.isEmpty, "Frozen native numbers aren't served as live")
    }

    func testComposeReportsMacRunningWhenHeartbeatFresh() {
        let now = makeDate("2026-12-04T10:00:00Z")
        let response = BridgeResponseComposer.compose(
            macSide: macState(heartbeatAt: now.addingTimeInterval(-90)), request: makeRequest(), macAppVersion: "2.10.6", now: now)
        XCTAssertEqual(response.macAppRunning, true)
        XCTAssertEqual(response.nativeSnapshots.map(\.provider), ["codex"])
    }

    /// A file from a Mac app that predates heartbeats can't say; keep serving it as before.
    func testComposeWithoutHeartbeatIsUnknownAndKeepsNativeSnapshots() {
        let response = BridgeResponseComposer.compose(
            macSide: macState(heartbeatAt: nil), request: makeRequest(), macAppVersion: "2.10.5")
        XCTAssertNil(response.macAppRunning)
        XCTAssertEqual(response.nativeSnapshots.count, 1)
    }

    /// No mac-side.json = no menu-bar app here (Safari-only App Store user, or after an
    /// uninstall). Nothing is live, and the reply says the app is absent so the extension
    /// shows "works on its own" rather than "open the Mac app" (R1).
    func testComposeWithoutMacSideFileReportsAppAbsent() {
        let response = BridgeResponseComposer.compose(macSide: nil, request: makeRequest(), macAppVersion: "unknown")
        XCTAssertEqual(response.macAppRunning, false)
        XCTAssertEqual(response.macAppPresent, false)
        XCTAssertTrue(response.nativeSnapshots.isEmpty)
    }

    /// Installed but quit: the file is there with a stale heartbeat, so the warning stays.
    func testComposeWithStaleHeartbeatReportsPresentButNotRunning() {
        var mac = makeMacState()
        mac.heartbeatAt = Date(timeIntervalSince1970: 0)
        let response = BridgeResponseComposer.compose(macSide: mac, request: makeRequest(), macAppVersion: "2.10.6")
        XCTAssertEqual(response.macAppRunning, false)
        XCTAssertEqual(response.macAppPresent, true)
    }

    /// Files from 2.10.5 have no heartbeat, so a newer reader can't tell.
    func testPreviousReleaseMacSideHasNoHeartbeat() throws {
        let json = #"{"updatedAt":"2026-12-04T10:00:00Z","macAppVersion":"2.10.5","nativeSnapshots":{},"providerVisibility":{},"pendingCommands":[]}"#
        let mac = try JSONDecoder.bridge.decode(MacSideState.self, from: Data(json.utf8))
        XCTAssertNil(mac.heartbeatAt)
        XCTAssertNil(mac.isMacAppRunning(at: Date()))
    }

    func testMacSideHeartbeatRoundTrips() throws {
        var state = makeMacState()
        state.heartbeatAt = makeDate("2026-12-04T10:00:00Z")
        let decoded = try JSONDecoder.bridge.decode(MacSideState.self, from: JSONEncoder.bridge.encode(state))
        XCTAssertEqual(decoded.heartbeatAt, state.heartbeatAt)
    }
}

// MARK: - Shapes the merged extension sends (fix/audit-ext)

final class BridgeExtensionWireShapeTests: XCTestCase {

    /// `sendWithoutConsent`: no snapshots, no settings, whole-second date.
    private let bareRequest = #"{"schemaVersion":1,"envelopeSentAt":"2026-12-04T10:00:00Z","extensionId":"x","snapshots":[]}"#
    /// The `revoke` send adds `clearWebSnapshots: true` to the same bare shape.
    private let revokeRequest = #"{"schemaVersion":1,"envelopeSentAt":"2026-12-04T10:00:00Z","extensionId":"x","snapshots":[],"clearWebSnapshots":true}"#

    func testBarePingWithoutSettingsDecodesAndIsAnswered() throws {
        let request = try BridgeRequestDecoder.decode(Data(bareRequest.utf8)).get()
        XCTAssertNil(request.settings)
        XCTAssertFalse(request.wantsWebSnapshotsCleared)

        let t0 = makeDate("2026-12-04T10:00:00Z")
        let existing = makeExtState(snapshots: ["chatgpt": makeSnapshot(provider: "chatgpt", capturedAt: t0)])
        let merged = BridgeMerger.merge(existing: existing, request: request, now: t0)
        XCTAssertEqual(Array(merged.snapshots.keys), ["chatgpt"], "A ping must not wipe readings")

        let response = BridgeResponseComposer.compose(macSide: makeMacState(), request: request, macAppVersion: "2.10.6")
        XCTAssertTrue(response.ok)
        XCTAssertEqual(response.bridgeSchemaVersion, 1)
    }

    func testRevokeRequestClearsThisSourcesSnapshots() throws {
        let request = try BridgeRequestDecoder.decode(Data(revokeRequest.utf8)).get()
        XCTAssertTrue(request.wantsWebSnapshotsCleared)

        let t0 = makeDate("2026-12-04T10:00:00Z")
        let existing = makeExtState(snapshots: [
            "chatgpt": makeSnapshot(provider: "chatgpt", capturedAt: t0),
            "grok": makeSnapshot(provider: "grok", capturedAt: t0),
        ])
        XCTAssertTrue(BridgeMerger.merge(existing: existing, request: request, now: t0).snapshots.isEmpty)
    }

    /// Whole-second (new extension) and millisecond (older extensions) stamps both decode.
    func testBothDateFormsDecode() throws {
        let millis = bareRequest.replacingOccurrences(of: "10:00:00Z", with: "10:00:00.123Z")
        let whole = try BridgeRequestDecoder.decode(Data(bareRequest.utf8)).get()
        let fractional = try BridgeRequestDecoder.decode(Data(millis.utf8)).get()
        XCTAssertEqual(fractional.envelopeSentAt.timeIntervalSince(whole.envelopeSentAt), 0.123, accuracy: 1e-6)
    }

    /// The extension caps its schemaVersion at the one the Mac last reported, so the
    /// version must be in every reply, error replies included.
    func testErrorReasonForNewerUndecodableRequestStillNamesTheVersion() {
        guard case .failure(let failure) = BridgeRequestDecoder.decode(Data(#"{"schemaVersion":2}"#.utf8)) else {
            return XCTFail("Expected a failure")
        }
        XCTAssertEqual(failure, .unsupportedSchema(2))
    }
}
