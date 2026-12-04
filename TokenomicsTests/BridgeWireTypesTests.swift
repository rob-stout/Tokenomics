import XCTest
@testable import Tokenomics

// MARK: - Bridge Wire Types — Codable Round-Trip Tests

final class BridgeWireTypesTests: XCTestCase {

    // MARK: - ProviderId.chatgpt

    func testChatGPT_rawValue() {
        XCTAssertEqual(ProviderId.chatgpt.rawValue, "chatgpt")
    }

    func testChatGPT_displayName() {
        XCTAssertEqual(ProviderId.chatgpt.displayName, "ChatGPT")
    }

    func testChatGPT_shortLabel() {
        XCTAssertEqual(ProviderId.chatgpt.shortLabel, "ChatGPT")
    }

    func testChatGPT_appearsInAllCases() {
        XCTAssertTrue(ProviderId.allCases.contains(.chatgpt))
    }

    // MARK: - ProviderVisibilitySetting round-trip

    func testProviderVisibilitySetting_roundTrip() throws {
        let original = ProviderVisibilitySetting(
            enabled: true,
            lastChangedAt: Date(timeIntervalSince1970: 1_747_000_000)
        )

        let data = try JSONEncoder.bridge.encode(original)
        let decoded = try JSONDecoder.bridge.decode(ProviderVisibilitySetting.self, from: data)

        XCTAssertEqual(decoded.enabled, original.enabled)
        // ISO 8601 serialization truncates sub-second precision — compare within 1 second
        XCTAssertEqual(
            decoded.lastChangedAt.timeIntervalSince1970,
            original.lastChangedAt.timeIntervalSince1970,
            accuracy: 1.0
        )
    }

    func testProviderVisibilitySetting_disabledState_roundTrip() throws {
        let original = ProviderVisibilitySetting(
            enabled: false,
            lastChangedAt: Date(timeIntervalSince1970: 1_700_000_000)
        )

        let data = try JSONEncoder.bridge.encode(original)
        let decoded = try JSONDecoder.bridge.decode(ProviderVisibilitySetting.self, from: data)

        XCTAssertEqual(decoded, original)
    }

    // MARK: - BridgeRequest round-trip

    func testBridgeRequest_fullPayload_roundTrip() throws {
        let capturedAt = Date(timeIntervalSince1970: 1_747_100_000)
        let resetsAt = Date(timeIntervalSince1970: 1_747_118_000)
        let sentAt = Date(timeIntervalSince1970: 1_747_100_001)
        let changedAt = Date(timeIntervalSince1970: 1_746_000_000)

        let window = BridgeWindow(
            label: "5h",
            utilization: 0.42,
            resetsAt: resetsAt,
            windowDurationSec: 18000,
            sublabelOverride: nil
        )

        let snapshot = BridgeSnapshot(
            provider: "midjourney",
            capturedAt: capturedAt,
            estimated: false,
            shortWindow: window,
            longWindow: nil,
            planLabel: "Pro"
        )

        let visibility: [String: ProviderVisibilitySetting] = [
            "claude": ProviderVisibilitySetting(enabled: true, lastChangedAt: changedAt),
            "chatgpt": ProviderVisibilitySetting(enabled: true, lastChangedAt: changedAt),
        ]

        let original = BridgeRequest(
            schemaVersion: 1,
            envelopeSentAt: sentAt,
            extensionId: "abc123",
            snapshots: [snapshot],
            settings: BridgeSettings(providerVisibility: visibility),
            requestedActions: BridgeRequestedActions(refreshNativeProviders: false)
        )

        let data = try JSONEncoder.bridge.encode(original)
        let decoded = try JSONDecoder.bridge.decode(BridgeRequest.self, from: data)

        XCTAssertEqual(decoded.schemaVersion, original.schemaVersion)
        XCTAssertEqual(decoded.extensionId, original.extensionId)
        XCTAssertEqual(decoded.snapshots.count, 1)
        XCTAssertEqual(decoded.snapshots[0].provider, "midjourney")
        XCTAssertEqual(decoded.snapshots[0].estimated, false)
        XCTAssertEqual(decoded.snapshots[0].shortWindow.utilization, 0.42, accuracy: 0.001)
        XCTAssertEqual(decoded.snapshots[0].planLabel, "Pro")
        XCTAssertNil(decoded.snapshots[0].longWindow)
        XCTAssertEqual(decoded.settings?.providerVisibility["claude"]?.enabled, true)
        XCTAssertEqual(decoded.settings?.providerVisibility["chatgpt"]?.enabled, true)
        XCTAssertEqual(decoded.requestedActions?.refreshNativeProviders, false)
    }

    func testBridgeRequest_optionalFieldsNil_roundTrip() throws {
        let original = BridgeRequest(
            schemaVersion: 1,
            envelopeSentAt: Date(timeIntervalSince1970: 1_747_100_000),
            extensionId: "test-id",
            snapshots: [],
            settings: nil,
            requestedActions: nil
        )

        let data = try JSONEncoder.bridge.encode(original)
        let decoded = try JSONDecoder.bridge.decode(BridgeRequest.self, from: data)

        XCTAssertNil(decoded.settings)
        XCTAssertNil(decoded.requestedActions)
        XCTAssertTrue(decoded.snapshots.isEmpty)
    }

    // MARK: - BridgeResponse round-trip

    func testBridgeResponse_withCommands_roundTrip() throws {
        let ackedAt = Date(timeIntervalSince1970: 1_747_100_010)
        let capturedAt = Date(timeIntervalSince1970: 1_747_099_900)
        let resetsAt = Date(timeIntervalSince1970: 1_747_117_900)

        let nativeWindow = BridgeWindow(
            label: "7d",
            utilization: 0.15,
            resetsAt: resetsAt,
            windowDurationSec: 604800,
            sublabelOverride: "Resets Sunday"
        )

        let nativeSnapshot = BridgeSnapshot(
            provider: "codex",
            capturedAt: capturedAt,
            estimated: nil,
            shortWindow: nativeWindow,
            longWindow: nil,
            planLabel: "GPT-5 Pro"
        )

        let original = BridgeResponse(
            ok: true,
            bridgeSchemaVersion: 1,
            macAppVersion: "2.9.0",
            ackedAt: ackedAt,
            nativeSnapshots: [nativeSnapshot],
            settings: nil,
            commands: [BridgeCommand(kind: "refreshWebProviders")],
            error: nil
        )

        let data = try JSONEncoder.bridge.encode(original)
        let decoded = try JSONDecoder.bridge.decode(BridgeResponse.self, from: data)

        XCTAssertTrue(decoded.ok)
        XCTAssertEqual(decoded.bridgeSchemaVersion, 1)
        XCTAssertEqual(decoded.macAppVersion, "2.9.0")
        XCTAssertEqual(decoded.nativeSnapshots.count, 1)
        XCTAssertEqual(decoded.nativeSnapshots[0].provider, "codex")
        XCTAssertEqual(decoded.nativeSnapshots[0].shortWindow.sublabelOverride, "Resets Sunday")
        XCTAssertEqual(decoded.commands.count, 1)
        XCTAssertEqual(decoded.commands[0].kind, "refreshWebProviders")
        XCTAssertNil(decoded.error)
    }

    func testBridgeResponse_errorPath_roundTrip() throws {
        let original = BridgeResponse(
            ok: false,
            bridgeSchemaVersion: 1,
            macAppVersion: "2.9.0",
            ackedAt: Date(timeIntervalSince1970: 1_747_100_000),
            nativeSnapshots: [],
            settings: nil,
            commands: [],
            error: "unsupported schema version"
        )

        let data = try JSONEncoder.bridge.encode(original)
        let decoded = try JSONDecoder.bridge.decode(BridgeResponse.self, from: data)

        XCTAssertFalse(decoded.ok)
        XCTAssertEqual(decoded.error, "unsupported schema version")
        XCTAssertTrue(decoded.commands.isEmpty)
    }

    // MARK: - BridgeWindow with longWindow present

    func testBridgeSnapshot_withLongWindow_roundTrip() throws {
        let resetsAt = Date(timeIntervalSince1970: 1_747_118_000)
        let capturedAt = Date(timeIntervalSince1970: 1_747_100_000)

        let shortWindow = BridgeWindow(
            label: "5h",
            utilization: 0.8,
            resetsAt: resetsAt,
            windowDurationSec: 18000,
            sublabelOverride: nil
        )
        let longWindow = BridgeWindow(
            label: "7d",
            utilization: 0.3,
            resetsAt: resetsAt,
            windowDurationSec: 604800,
            sublabelOverride: nil
        )

        let snapshot = BridgeSnapshot(
            provider: "claude",
            capturedAt: capturedAt,
            estimated: nil,
            shortWindow: shortWindow,
            longWindow: longWindow,
            planLabel: "Max 5"
        )

        let data = try JSONEncoder.bridge.encode(snapshot)
        let decoded = try JSONDecoder.bridge.decode(BridgeSnapshot.self, from: data)

        XCTAssertEqual(decoded.provider, "claude")
        XCTAssertNil(decoded.estimated)
        let longUtil = try XCTUnwrap(decoded.longWindow?.utilization)
        XCTAssertEqual(longUtil, 0.3, accuracy: 0.001)
        XCTAssertEqual(decoded.longWindow?.windowDurationSec, 604800)
        XCTAssertEqual(decoded.planLabel, "Max 5")
    }
}

// MARK: - Bridge dates (C1)
//
// These call `BridgeDate` and `JSONDecoder.bridge` directly, so they check the parser
// itself rather than how lenient the macOS running the tests happens to be: the system
// `.iso8601` strategy accepts these strings on macOS 26+ and rejects them on 14 and 15.

final class BridgeDateTests: XCTestCase {

    /// 2026-12-07T06:00:00Z
    private let base: TimeInterval = 1_796_623_200

    func testParse_acceptsOneToNineFractionDigits() throws {
        let cases: [(String, TimeInterval)] = [
            ("2026-12-07T06:00:00.1Z", 0.1),
            ("2026-12-07T06:00:00.12Z", 0.12),
            ("2026-12-07T06:00:00.123Z", 0.123),
            ("2026-12-07T06:00:00.1234Z", 0.1234),
            ("2026-12-07T06:00:00.12345Z", 0.12345),
            ("2026-12-07T06:00:00.123456Z", 0.123456),
            ("2026-12-07T06:00:00.1234567Z", 0.1234567),
            ("2026-12-07T06:00:00.12345678Z", 0.12345678),
            ("2026-12-07T06:00:00.123456789Z", 0.123456789),
        ]
        for (string, fraction) in cases {
            let date = try XCTUnwrap(BridgeDate.parse(string), string)
            XCTAssertEqual(date.timeIntervalSince1970, base + fraction, accuracy: 1e-6, string)
        }
    }

    func testParse_acceptsWholeSecondsAndOffsets() throws {
        XCTAssertEqual(try XCTUnwrap(BridgeDate.parse("2026-12-07T06:00:00Z")).timeIntervalSince1970, base)
        XCTAssertEqual(try XCTUnwrap(BridgeDate.parse("2026-12-07T06:00:00+00:00")).timeIntervalSince1970, base)
        XCTAssertEqual(try XCTUnwrap(BridgeDate.parse("2026-12-07T07:00:00+01:00")).timeIntervalSince1970, base)
        // Claude's resets_at shape: microseconds plus a numeric offset.
        let claude = try XCTUnwrap(BridgeDate.parse("2026-11-26T03:19:59.582303+00:00"))
        XCTAssertEqual(claude.timeIntervalSince1970, 1_795_663_199.582303, accuracy: 1e-6)
    }

    func testParse_rejectsMalformedAndZonelessStrings() {
        for bad in ["", "garbage", "2026-12-07", "2026-12-07T06:00:00", "2026-12-07T06:00:00.Z",
                    "2026-12-07T06:00:00.123", "Mon, 07 Dec 2026 06:00:00 GMT"] {
            XCTAssertNil(BridgeDate.parse(bad), bad)
        }
    }

    /// Older extensions and Mac builds read whole seconds only, so that's all the Mac writes.
    func testEncoder_writesWholeSecondUTC() throws {
        let stamp = ProviderOrderSetting(order: ["claude"], lastChangedAt: Date(timeIntervalSince1970: base + 0.9))
        let json = try XCTUnwrap(String(data: JSONEncoder.bridge.encode(stamp), encoding: .utf8))
        XCTAssertTrue(json.contains("\"2026-12-07T06:00:00Z\""), json)
    }

    /// The shapes the extension really sends: `toISOString()` envelope and capture
    /// stamps, plus pass-through provider resets with 6-digit fractions.
    func testDecoder_acceptsWhatBridgeTsEmits() throws {
        let json = """
        {"schemaVersion":1,"envelopeSentAt":"2026-12-04T14:56:03.222Z","extensionId":"x",
         "snapshots":[
          {"provider":"claude","capturedAt":"2026-12-04T10:00:00.123Z","planLabel":"Max",
           "shortWindow":{"label":"5h","utilization":0.4,"resetsAt":"2026-11-26T03:19:59.582303+00:00","windowDurationSec":18000},
           "longWindow":null},
          {"provider":"perplexity","capturedAt":"2026-12-04T10:00:00Z","planLabel":"Pro",
           "shortWindow":{"label":"Week","utilization":0.1,"resetsAt":"2026-12-07T19:11:48.858000Z","windowDurationSec":604800},
           "longWindow":null}],
         "settings":{"providerVisibility":{"grok":{"enabled":false,"lastChangedAt":"2026-12-04T10:00:05.900Z"}}}}
        """
        let request = try JSONDecoder.bridge.decode(BridgeRequest.self, from: Data(json.utf8))
        XCTAssertEqual(request.envelopeSentAt.timeIntervalSince1970, 1_796_396_163.222, accuracy: 1e-3)
        XCTAssertEqual(request.snapshots.map(\.provider), ["claude", "perplexity"])
        XCTAssertEqual(request.snapshots[0].capturedAt.timeIntervalSince1970, 1_796_378_400.123, accuracy: 1e-3)
        XCTAssertEqual(request.snapshots[1].shortWindow.resetsAt.timeIntervalSince1970, 1_796_670_708.858, accuracy: 1e-3)
        XCTAssertTrue(request.droppedSnapshots.isEmpty)
        XCTAssertEqual(request.settings?.providerVisibility["grok"]?.enabled, false)
    }
}

// MARK: - Lossy snapshot decoding (CD2-1) and the clear flag (CD2-2)

final class BridgeRequestDecodingTests: XCTestCase {

    private func snapshotJSON(_ provider: String, resetsAt: String = "2026-12-07T06:00:00Z", utilization: String = "0.5") -> String {
        """
        {"provider":"\(provider)","capturedAt":"2026-12-04T10:00:00.123Z","planLabel":"Pro",
         "shortWindow":{"label":"5h","utilization":\(utilization),"resetsAt":"\(resetsAt)","windowDurationSec":18000},
         "longWindow":null}
        """
    }

    private func requestJSON(snapshots: [String], extra: String = "") -> Data {
        Data("""
        {"schemaVersion":1,"envelopeSentAt":"2026-12-04T10:00:00.000Z","extensionId":"x",
         "snapshots":[\(snapshots.joined(separator: ","))]\(extra)}
        """.utf8)
    }

    func testOneUndecodableSnapshotDoesNotRejectTheRequest() throws {
        let data = requestJSON(snapshots: [
            snapshotJSON("chatgpt"),
            snapshotJSON("perplexity", resetsAt: "2026-12-07"),   // date only
            snapshotJSON("grok", utilization: "null"),             // NaN serialised by JSON.stringify
            snapshotJSON("midjourney"),
        ])
        let request = try JSONDecoder.bridge.decode(BridgeRequest.self, from: data)
        XCTAssertEqual(request.snapshots.map(\.provider), ["chatgpt", "midjourney"])
        XCTAssertEqual(request.droppedSnapshots.count, 2)
    }

    func testClearWebSnapshots_readFromTopLevelOrRequestedActions() throws {
        let none = try JSONDecoder.bridge.decode(BridgeRequest.self, from: requestJSON(snapshots: []))
        XCTAssertFalse(none.wantsWebSnapshotsCleared)

        let topLevel = try JSONDecoder.bridge.decode(
            BridgeRequest.self, from: requestJSON(snapshots: [], extra: ",\"clearWebSnapshots\":true"))
        XCTAssertTrue(topLevel.wantsWebSnapshotsCleared)

        let inActions = try JSONDecoder.bridge.decode(
            BridgeRequest.self, from: requestJSON(snapshots: [], extra: ",\"requestedActions\":{\"clearWebSnapshots\":true}"))
        XCTAssertTrue(inActions.wantsWebSnapshotsCleared)
    }

    /// The bookkeeping field never goes on the wire.
    func testDroppedSnapshotsIsNotEncoded() throws {
        var request = try JSONDecoder.bridge.decode(BridgeRequest.self, from: requestJSON(snapshots: []))
        request.droppedSnapshots = ["x"]
        let json = try XCTUnwrap(String(data: JSONEncoder.bridge.encode(request), encoding: .utf8))
        XCTAssertFalse(json.contains("droppedSnapshots"))
    }
}
