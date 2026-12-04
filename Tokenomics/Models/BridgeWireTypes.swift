import Foundation

// MARK: - Top-level envelopes

/// Request envelope sent from the browser extension to the TokenomicsBridge native host.
struct BridgeRequest: Codable, Sendable {
    let schemaVersion: Int
    let envelopeSentAt: Date
    let extensionId: String
    let snapshots: [BridgeSnapshot]
    let settings: BridgeSettings?
    let requestedActions: BridgeRequestedActions?
    /// The user stopped reading and deleted their data in the extension: drop the web
    /// readings this source already bridged instead of keeping them for up to 48 h.
    /// Optional: extensions that predate it never send it. The same flag is also
    /// honoured inside `requestedActions` (see `wantsWebSnapshotsCleared`).
    var clearWebSnapshots: Bool? = nil
    /// Descriptions of snapshots that couldn't be decoded and were dropped, so the host
    /// can log them. Never on the wire.
    var droppedSnapshots: [String] = []

    private enum CodingKeys: String, CodingKey {
        case schemaVersion, envelopeSentAt, extensionId, snapshots, settings, requestedActions, clearWebSnapshots
    }

    /// True when the extension asked for its bridged web readings to be forgotten,
    /// whichever of the two places it put the flag.
    var wantsWebSnapshotsCleared: Bool {
        clearWebSnapshots == true || requestedActions?.clearWebSnapshots == true
    }
}

extension BridgeRequest {
    /// Decodes `snapshots` one by one: a single reading with a date or number the Mac
    /// can't read used to reject the whole request, cutting off every web pool.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        schemaVersion = try container.decode(Int.self, forKey: .schemaVersion)
        envelopeSentAt = try container.decode(Date.self, forKey: .envelopeSentAt)
        extensionId = try container.decode(String.self, forKey: .extensionId)
        let lossy = try container.decode([LossyElement<BridgeSnapshot>].self, forKey: .snapshots)
        snapshots = lossy.compactMap(\.value)
        droppedSnapshots = lossy.compactMap(\.failure)
        settings = try container.decodeIfPresent(BridgeSettings.self, forKey: .settings)
        requestedActions = try container.decodeIfPresent(BridgeRequestedActions.self, forKey: .requestedActions)
        clearWebSnapshots = try container.decodeIfPresent(Bool.self, forKey: .clearWebSnapshots)
    }
}

/// One element of a collection decoded on its own: always succeeds, holding either the
/// value or a description of why it failed. Lets the bridge drop one bad snapshot
/// instead of failing the whole message or file.
struct LossyElement<Value: Decodable>: Decodable {
    let value: Value?
    let failure: String?

    init(from decoder: Decoder) throws {
        do {
            value = try Value(from: decoder)
            failure = nil
        } catch {
            value = nil
            failure = "\(error)"
        }
    }
}

/// Response envelope written by the TokenomicsBridge host back to the extension.
struct BridgeResponse: Codable, Sendable {
    let ok: Bool
    let bridgeSchemaVersion: Int
    let macAppVersion: String
    let ackedAt: Date
    let nativeSnapshots: [BridgeSnapshot]
    let settings: BridgeSettings?
    let commands: [BridgeCommand]
    let error: String?
    /// Whether the menu-bar app is running, from its heartbeat in mac-side.json. Nil
    /// when unknown (a Mac app too old to write a heartbeat). When false the reply
    /// carries no native snapshots, so the extension doesn't show frozen Mac numbers as
    /// live. Optional: older extensions ignore it.
    var macAppRunning: Bool? = nil
    /// False when there is no mac-side.json at all: the menu-bar app was never
    /// installed (a Safari-only App Store user) or was uninstalled. Lets the extension
    /// tell "no Mac app" (works on its own) apart from "installed but not running"
    /// (open it to sync). Nil from hosts that predate it; older extensions ignore it.
    var macAppPresent: Bool? = nil
}

// MARK: - Snapshot

/// Provider usage snapshot exchanged on the wire. Both sides produce and consume this shape.
struct BridgeSnapshot: Codable, Sendable {
    /// Raw `ProviderId.rawValue` string — both sides derive display strings locally.
    let provider: String
    let capturedAt: Date
    let estimated: Bool?
    let shortWindow: BridgeWindow
    let longWindow: BridgeWindow?
    let planLabel: String
    /// Extra bars under the two main ones (Perplexity Deep Research, Claude per-model
    /// weekly limits). Optional: extensions before 1.1.4 don't send it.
    var extraWindows: [BridgeWindow]? = nil
    /// Pay-as-you-go balance (Perplexity / Claude usage credits), in major units.
    var credits: BridgeCredits? = nil
}

/// A credit balance as exchanged on the wire.
struct BridgeCredits: Codable, Sendable, Equatable {
    let used: Double
    /// Nil when the account has no cap.
    let limit: Double?
    let currency: String
}

/// A single usage window as exchanged on the wire.
struct BridgeWindow: Codable, Sendable {
    let label: String
    /// Utilization expressed as a fraction in 0...1.
    let utilization: Double
    let resetsAt: Date
    let windowDurationSec: TimeInterval
    let sublabelOverride: String?
    /// Show a live reset countdown after the override (see `WindowUsage`). Optional: older
    /// extensions and apps neither send nor read it.
    var showsResetWithOverride: Bool? = nil
}

// MARK: - Settings sync

/// Provider visibility settings, keyed by `ProviderId.rawValue`.
/// Timestamp-wins conflict resolution applies per provider key.
struct BridgeSettings: Codable, Sendable {
    let providerVisibility: [String: ProviderVisibilitySetting]
    /// Tab order, newest `lastChangedAt` wins. Optional so an older Mac app or
    /// extension that doesn't know about it simply ignores the field.
    var providerOrder: ProviderOrderSetting? = nil
}

/// The user's provider tab order (`ProviderId.rawValue`s), stamped for
/// newest-wins reconciliation. One timestamp for the whole list, because a
/// reorder is a single gesture that moves several providers at once.
struct ProviderOrderSetting: Codable, Sendable, Equatable {
    var order: [String]
    var lastChangedAt: Date
}

// MARK: - Actions / commands

/// Actions the extension is requesting the Mac app perform.
struct BridgeRequestedActions: Codable, Sendable {
    let refreshNativeProviders: Bool?
    /// Same meaning as `BridgeRequest.clearWebSnapshots`; accepted here too because the
    /// extension already sends its pending actions in this object.
    var clearWebSnapshots: Bool? = nil
}

/// A command the Mac app sends to the extension.
/// Unknown `kind` values are silently ignored by the receiver.
struct BridgeCommand: Codable, Sendable {
    let kind: String
    /// When the Mac issued it. The extension acts on each issue once, and the bridge
    /// stops handing out commands older than `BridgeCommand.lifetime`: a command left
    /// in mac-side.json used to be re-delivered on every exchange, so one click on
    /// refresh made the extension re-poll every site every few seconds, indefinitely.
    var issuedAt: Date? = nil

    static let lifetime: TimeInterval = 5 * 60

    func isCurrent(at now: Date) -> Bool {
        guard let issuedAt else { return false }
        return now.timeIntervalSince(issuedAt) < Self.lifetime
    }
}

// MARK: - Dates on the wire

/// ISO 8601 dates for the bridge, read and written without the OS's `.iso8601` strategy.
///
/// Why not `.iso8601`: the system strategy only accepts fractional seconds from the
/// Swift 6.2 Foundation that shipped with macOS 26. The extension stamps every request
/// with `toISOString()` (`"…00.123Z"`), so on macOS 14 and 15 every request failed to
/// decode. Here the fraction is split off and parsed by hand, and only the whole-second
/// remainder reaches `ISO8601DateFormatter` — a form every supported macOS accepts.
/// So the result is the same on 14, 15 and 26+, and tests on any OS exercise it.
enum BridgeDate {

    /// Parses `2026-12-07T06:00:00Z`, `…00.123Z`, `…00.582303+00:00` (any number of
    /// fraction digits). Nil for anything else.
    static func parse(_ string: String) -> Date? {
        guard let timeStart = string.firstIndex(of: "T"),
              let dot = string[timeStart...].firstIndex(of: ".") else {
            return wholeSecondFormatter().date(from: string)
        }
        let digitsStart = string.index(after: dot)
        let digitsEnd = string[digitsStart...].firstIndex { !("0"..."9").contains($0) } ?? string.endIndex
        let digits = string[digitsStart..<digitsEnd]
        guard !digits.isEmpty, let fraction = Double("0." + digits) else { return nil }
        let wholeSeconds = String(string[..<dot]) + string[digitsEnd...]
        return wholeSecondFormatter().date(from: wholeSeconds)?.addingTimeInterval(fraction)
    }

    /// Whole-second UTC (`2026-12-07T06:00:00Z`), the one form every shipped extension
    /// and Mac build reads. The fraction is truncated, not rounded, so a stamp is never
    /// written later than the moment it records.
    static func string(from date: Date) -> String {
        let whole = Date(timeIntervalSince1970: floor(date.timeIntervalSince1970))
        return wholeSecondFormatter().string(from: whole)
    }

    /// A fresh formatter per call: `ISO8601DateFormatter` isn't `Sendable`, and a bridge
    /// message carries only a few dozen dates.
    private static func wholeSecondFormatter() -> ISO8601DateFormatter {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }
}

// MARK: - JSON coding helpers

extension JSONEncoder {
    /// Shared encoder for the bridge wire and files: whole-second UTC dates (see `BridgeDate`).
    static var bridge: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(BridgeDate.string(from: date))
        }
        return encoder
    }
}

extension JSONDecoder {
    /// Shared decoder for the bridge wire and files. Used by the Chromium host, the
    /// Safari handler and the Mac app alike, so all three accept the same dates.
    static var bridge: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let raw = try container.decode(String.self)
            guard let date = BridgeDate.parse(raw) else {
                throw DecodingError.dataCorruptedError(
                    in: container,
                    debugDescription: "Expected an ISO 8601 date with a time zone, got \"\(raw)\""
                )
            }
            return date
        }
        return decoder
    }
}
