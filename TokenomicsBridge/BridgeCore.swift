import Foundation
import Darwin

// MARK: - State-file shapes

/// State written by the bridge on behalf of the browser extension.
/// The Mac app's WebCompanionService reads this file.
struct ExtSideState: Codable, Sendable {
    var updatedAt: Date
    /// Per-provider snapshots keyed by ProviderId.rawValue.
    var snapshots: [String: BridgeSnapshot]
    /// Per-provider visibility settings keyed by ProviderId.rawValue.
    var providerVisibility: [String: ProviderVisibilitySetting]
    /// Tab order from the extension; newest `lastChangedAt` wins.
    var providerOrder: ProviderOrderSetting? = nil

    private enum CodingKeys: String, CodingKey {
        case updatedAt, snapshots, providerVisibility, providerOrder
    }
}

extension ExtSideState {
    /// Snapshots are decoded one by one. The Safari handler (App Store app) and the
    /// menu-bar app ship on separate schedules but read each other's files, so one
    /// snapshot one side can't read must not hide every other pool.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        updatedAt = try container.decode(Date.self, forKey: .updatedAt)
        snapshots = try container.decode([String: LossyElement<BridgeSnapshot>].self, forKey: .snapshots)
            .compactMapValues(\.value)
        providerVisibility = try container.decode([String: ProviderVisibilitySetting].self, forKey: .providerVisibility)
        providerOrder = try container.decodeIfPresent(ProviderOrderSetting.self, forKey: .providerOrder)
    }
}

/// State written by the Mac app and read by the bridge to compose responses.
/// The bridge never writes this file — Agent 3 (MacSideStateExporter) owns it.
struct MacSideState: Codable, Sendable {
    var updatedAt: Date
    var macAppVersion: String
    /// Per-provider snapshots from native sources, keyed by ProviderId.rawValue.
    var nativeSnapshots: [String: BridgeSnapshot]
    /// Per-provider visibility settings keyed by ProviderId.rawValue.
    var providerVisibility: [String: ProviderVisibilitySetting]
    /// Commands to deliver in the next bridge response.
    /// The bridge reads but does not mutate this array.
    var pendingCommands: [BridgeCommand]
    /// The Mac's tab order. Optional: files written by older builds lack it.
    var providerOrder: ProviderOrderSetting? = nil
    /// Rewritten about once a minute while the menu-bar app runs (`updatedAt` only moves
    /// when data changes), so a host can tell a running app from a file left behind by
    /// one that quit or was deleted. Optional: files written by older builds lack it.
    var heartbeatAt: Date? = nil

    private enum CodingKeys: String, CodingKey {
        case updatedAt, macAppVersion, nativeSnapshots, providerVisibility, pendingCommands, providerOrder, heartbeatAt
    }
}

extension MacSideState {
    /// Native snapshots are decoded one by one, for the same cross-version reason as
    /// `ExtSideState`.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        updatedAt = try container.decode(Date.self, forKey: .updatedAt)
        macAppVersion = try container.decode(String.self, forKey: .macAppVersion)
        nativeSnapshots = try container.decode([String: LossyElement<BridgeSnapshot>].self, forKey: .nativeSnapshots)
            .compactMapValues(\.value)
        providerVisibility = try container.decode([String: ProviderVisibilitySetting].self, forKey: .providerVisibility)
        pendingCommands = try container.decode([BridgeCommand].self, forKey: .pendingCommands)
        providerOrder = try container.decodeIfPresent(ProviderOrderSetting.self, forKey: .providerOrder)
        heartbeatAt = try container.decodeIfPresent(Date.self, forKey: .heartbeatAt)
    }

    /// How old the heartbeat may get before the menu-bar app counts as not running.
    /// Five beats of slack, because a menu-bar agent's timers can be stretched by
    /// App Nap and a false "not running" would hide live Mac numbers.
    static let heartbeatStaleAfter: TimeInterval = 5 * 60

    /// Whether the menu-bar app that writes this file is running. Nil when the file
    /// predates heartbeats, so a newer reader can't tell.
    func isMacAppRunning(at now: Date) -> Bool? {
        guard let heartbeatAt else { return nil }
        return now.timeIntervalSince(heartbeatAt) < Self.heartbeatStaleAfter
    }
}

// MARK: - BridgeFraming

/// Pure functions for Chrome Native Messaging Host wire framing.
///
/// Chrome NMH protocol: each message is a 4-byte native-endian UInt32 length
/// followed by that many bytes of UTF-8 JSON.
enum BridgeFraming {

    enum FramingError: Error {
        /// stdin returned fewer bytes than expected.
        case unexpectedEOF
        /// The declared message length exceeds the safety cap.
        case messageTooLarge(declared: Int, cap: Int)
    }

    static let maxMessageBytes = 65_536

    /// Encodes a JSON payload into a length-prefixed NMH frame.
    ///
    /// - Parameter jsonData: Raw UTF-8 JSON bytes.
    /// - Returns: 4-byte little-endian length prefix + JSON bytes.
    static func encode(jsonData: Data) -> Data {
        var length = UInt32(jsonData.count).littleEndian
        var frame = Data(bytes: &length, count: 4)
        frame.append(jsonData)
        return frame
    }

    /// Parses the length prefix from the first 4 bytes of a buffer.
    ///
    /// - Parameter headerBytes: Exactly 4 bytes from stdin.
    /// - Returns: The declared message length as an Int.
    /// - Throws: `FramingError.messageTooLarge` if the declared length exceeds the cap.
    static func parseLength(from headerBytes: Data) throws -> Int {
        precondition(headerBytes.count == 4, "parseLength requires exactly 4 bytes")
        let raw = headerBytes.withUnsafeBytes { $0.load(as: UInt32.self) }
        let length = Int(UInt32(littleEndian: raw))
        if length > maxMessageBytes {
            throw FramingError.messageTooLarge(declared: length, cap: maxMessageBytes)
        }
        return length
    }

    /// Reads one NMH-framed message from a raw Data buffer (no I/O).
    ///
    /// The buffer must contain at least 4 bytes (the length header) plus the
    /// declared payload length.
    ///
    /// - Parameter buffer: The full stdin contents (at least 4 bytes).
    /// - Returns: The JSON payload bytes.
    /// - Throws: `FramingError` on EOF or oversized message.
    static func decode(from buffer: Data) throws -> Data {
        guard buffer.count >= 4 else {
            throw FramingError.unexpectedEOF
        }
        let header = buffer.prefix(4)
        let length = try parseLength(from: header)
        guard buffer.count >= 4 + length else {
            throw FramingError.unexpectedEOF
        }
        return buffer.subdata(in: 4 ..< (4 + length))
    }
}

// MARK: - BridgeMerger

/// Merges browser-extension state (from a BridgeRequest) into existing ExtSideState.
///
/// Conflict resolution: per-key, the entry with the more recent timestamp wins.
/// Snapshots use `capturedAt`; visibility settings use `lastChangedAt`.
enum BridgeMerger {

    /// Produces a merged ExtSideState from an existing state and an incoming request.
    ///
    /// - Parameters:
    ///   - existing: The current contents of ext-side.json, or nil if the file is absent.
    ///   - request: The decoded BridgeRequest from the extension.
    ///   - now: The wall-clock time used to stamp `updatedAt`.
    /// - Returns: The merged ExtSideState ready to be written back to ext-side.json.
    static func merge(
        existing: ExtSideState?,
        request: BridgeRequest,
        now: Date = Date()
    ) -> ExtSideState {
        // "Stop reading and delete my data" in the extension: forget what this source
        // bridged, and ignore any reading that rode along on the same message.
        let clearing = request.wantsWebSnapshotsCleared
        var snapshots = clearing ? [:] : (existing?.snapshots ?? [:])
        var providerVisibility = existing?.providerVisibility ?? [:]

        // Merge snapshots: later capturedAt wins per provider key.
        for incoming in clearing ? [] : request.snapshots {
            let key = incoming.provider
            if let current = snapshots[key] {
                if incoming.capturedAt > current.capturedAt {
                    snapshots[key] = incoming
                }
            } else {
                snapshots[key] = incoming
            }
        }

        // Merge visibility settings: later lastChangedAt wins per provider key.
        if let incomingSettings = request.settings {
            for (key, incoming) in incomingSettings.providerVisibility {
                if let current = providerVisibility[key] {
                    if incoming.lastChangedAt > current.lastChangedAt {
                        providerVisibility[key] = incoming
                    }
                } else {
                    providerVisibility[key] = incoming
                }
            }
        }

        return ExtSideState(
            updatedAt: now,
            snapshots: snapshots,
            providerVisibility: providerVisibility,
            providerOrder: newerOrder(existing?.providerOrder, request.settings?.providerOrder)
        )
    }
}

extension BridgeMerger {
    /// The order with the later `lastChangedAt`; on a tie the existing one stays,
    /// so re-sending an already-applied order is a no-op (no ping-pong).
    static func newerOrder(_ current: ProviderOrderSetting?, _ incoming: ProviderOrderSetting?) -> ProviderOrderSetting? {
        guard let incoming else { return current }
        guard let current else { return incoming }
        return incoming.lastChangedAt > current.lastChangedAt ? incoming : current
    }

    /// Combines ext-side state from the Chromium and Safari locations: per key,
    /// the newer `capturedAt` / `lastChangedAt` wins.
    static func combine(_ states: [ExtSideState]) -> ExtSideState? {
        guard var result = states.first else { return nil }
        for other in states.dropFirst() {
            for (key, snap) in other.snapshots where (result.snapshots[key]?.capturedAt ?? .distantPast) < snap.capturedAt {
                result.snapshots[key] = snap
            }
            for (key, vis) in other.providerVisibility where (result.providerVisibility[key]?.lastChangedAt ?? .distantPast) < vis.lastChangedAt {
                result.providerVisibility[key] = vis
            }
            result.providerOrder = newerOrder(result.providerOrder, other.providerOrder)
            result.updatedAt = max(result.updatedAt, other.updatedAt)
        }
        return result
    }
}

// MARK: - BridgeResponseComposer

/// Composes a BridgeResponse from the current MacSideState and the incoming request.
enum BridgeResponseComposer {

    /// Builds a successful BridgeResponse using data from mac-side.json.
    ///
    /// - Parameters:
    ///   - macSide: The current contents of mac-side.json, or nil if the file is absent.
    ///   - request: The decoded BridgeRequest (used to stamp ackedAt from envelopeSentAt).
    ///   - macAppVersion: The running Mac app version string.
    ///   - now: Wall-clock time used to stamp `ackedAt`.
    /// - Returns: A fully formed BridgeResponse.
    static func compose(
        macSide: MacSideState?,
        request: BridgeRequest,
        macAppVersion: String,
        now: Date = Date()
    ) -> BridgeResponse {
        // No mac-side.json: the menu-bar app isn't here (never installed, as for a
        // Safari-only App Store user, or uninstalled). Nothing is live, so `false`, and
        // `macAppPresent: false` says why, so the extension doesn't ask the user to open
        // an app they don't have.
        let macAppRunning: Bool? = macSide.map { $0.isMacAppRunning(at: now) } ?? false
        // A quit (or deleted) Mac app leaves its last numbers on disk. Serving them would
        // show frozen native usage as current, so send none until it's back.
        let nativeSnapshots = macAppRunning == false ? [] : (macSide.map { Array($0.nativeSnapshots.values) } ?? [])
        // Only recent commands: undated ones (older apps) and stale ones are never re-sent.
        let commands = (macSide?.pendingCommands ?? []).filter { $0.isCurrent(at: now) }
        let mergedVisibility = mergeVisibility(
            macSide: macSide?.providerVisibility ?? [:],
            requestSettings: request.settings
        )
        let mergedOrder = BridgeMerger.newerOrder(macSide?.providerOrder, request.settings?.providerOrder)
        let settings = (mergedVisibility.isEmpty && mergedOrder == nil)
            ? nil
            : BridgeSettings(providerVisibility: mergedVisibility, providerOrder: mergedOrder)

        return BridgeResponse(
            ok: true,
            bridgeSchemaVersion: 1,
            macAppVersion: macAppVersion,
            ackedAt: now,
            nativeSnapshots: nativeSnapshots,
            settings: settings,
            commands: commands,
            error: nil,
            macAppRunning: macAppRunning,
            macAppPresent: macSide != nil
        )
    }

    /// Merges Mac-side visibility with the extension's incoming visibility settings,
    /// using the same timestamp-wins rule.
    private static func mergeVisibility(
        macSide: [String: ProviderVisibilitySetting],
        requestSettings: BridgeSettings?
    ) -> [String: ProviderVisibilitySetting] {
        var merged = macSide
        guard let incoming = requestSettings?.providerVisibility else { return merged }
        for (key, setting) in incoming {
            if let existing = merged[key] {
                if setting.lastChangedAt > existing.lastChangedAt {
                    merged[key] = setting
                }
            } else {
                merged[key] = setting
            }
        }
        return merged
    }
}

// MARK: - BridgeRequestDecoder

/// Turns a raw request into a `BridgeRequest`, shared by the Chromium host and the
/// Safari handler so both accept and reject exactly the same messages.
enum BridgeRequestDecoder {

    /// The request schema this build was written against.
    static let supportedSchemaVersion = 1

    enum Failure: Error, Equatable {
        /// A newer extension sent something this Mac app can't read.
        case unsupportedSchema(Int)
        case undecodable(String)

        /// The `error` text sent back in the `ok:false` reply.
        var message: String {
            switch self {
            case .unsupportedSchema(let version):
                return "unsupported schemaVersion \(version): this Tokenomics understands up to \(BridgeRequestDecoder.supportedSchemaVersion), update the Mac app"
            case .undecodable(let detail):
                return "decode failed: \(detail)"
            }
        }
    }

    /// Decodes first and judges the version second. Extensions auto-update within hours
    /// while the Mac app updates when its user says so, so a newer `schemaVersion` whose
    /// message still decodes (new fields are optional and ignored here) is accepted.
    /// Only a newer message that doesn't decode is refused, with a reason that says so.
    static func decode(_ data: Data) -> Result<BridgeRequest, Failure> {
        do {
            return .success(try JSONDecoder.bridge.decode(BridgeRequest.self, from: data))
        } catch {
            if let version = (try? JSONDecoder().decode(SchemaVersionProbe.self, from: data))?.schemaVersion,
               version > supportedSchemaVersion {
                return .failure(.unsupportedSchema(version))
            }
            return .failure(.undecodable("\(error)"))
        }
    }

    private struct SchemaVersionProbe: Decodable {
        let schemaVersion: Int
    }
}

// MARK: - BridgeFileIO

/// flock-protected atomic read/write helpers for the App Group container.
///
/// All methods are synchronous and intended to run on the bridge's main thread.
/// The bridge is a short-lived CLI process — no concurrency needed.
enum BridgeFileIO {

    enum IOError: Error {
        case containerUnavailable
        case flockFailed(Int32)
        case readFailed(Error)
        case writeFailed(Error)
        case renameFailed(Int32)
    }

    private static let groupIdentifier = "group.com.robstout.tokenomics"
    private static let extSideFilename = "ext-side.json"
    private static let macSideFilename = "mac-side.json"
    private static let lockFilename = "bridge.lock"

    /// Where the Chromium native-messaging helper and the Mac app share
    /// ext-side.json / mac-side.json / bridge.lock.
    ///
    /// Deliberately NOT the App Group container: on current macOS, a process
    /// launched by Chrome (not by the app or a shell) is denied access to
    /// `~/Library/Group Containers/<group>` with EPERM and no prompt, so every
    /// bridge call failed silently. Application Support has no such protection
    /// and the (unsandboxed) main app can use it too. This is the ONE place the
    /// path is defined so the helper and the app can't drift.
    ///
    /// `creatingIfNeeded: false` is for callers that only read: the Mac app reads this
    /// folder on every web-pool fetch, and creating it there would bring it back while
    /// (or after) an uninstall deletes it. `home` is a test seam.
    static func containerURL(
        creatingIfNeeded: Bool = true,
        home: URL = FileManager.default.homeDirectoryForCurrentUser
    ) -> URL? {
        let url = home
            .appendingPathComponent("Library/Application Support/Tokenomics/Bridge", isDirectory: true)
        if creatingIfNeeded {
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        }
        return url
    }

    /// The App Group container path, resolved manually for UNSANDBOXED callers
    /// (the Mac app) that want to read what the sandboxed Safari handler writes.
    /// The Chromium helper must not use this — see `containerURL()`.
    static func groupContainerURL() -> URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Group Containers", isDirectory: true)
            .appendingPathComponent(groupIdentifier, isDirectory: true)
    }

    /// Resolves the App Group container URL for SANDBOXED, entitled processes —
    /// the Safari extension handler (and the sandboxed companion app that reads
    /// the container for its status display). Sandboxed code carries the
    /// `com.apple.security.application-groups` entitlement, which authorizes
    /// this API directly. Confirmed empirically (Phase-0 spike): a sandboxed
    /// process signed with the same team resolves to the IDENTICAL container
    /// path `groupContainerURL()` above computes manually, so all callers — this
    /// one, the manual one, and the widget/main-app's own use of this same
    /// API — share one directory. The non-sandboxed stdio bridge tool must
    /// keep using `containerURL()` instead.
    static func sandboxedContainerURL() -> URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupIdentifier)
    }

    /// Opens (or creates) the lock file and acquires an exclusive flock.
    ///
    /// - Returns: The open file descriptor. Caller must `close(fd)` and `flock(fd, LOCK_UN)`.
    /// - Throws: `IOError.containerUnavailable` or `IOError.flockFailed`.
    static func acquireLock(in container: URL) throws -> Int32 {
        let lockPath = container.appendingPathComponent(lockFilename).path
        let fd = open(lockPath, O_RDWR | O_CREAT, 0o666)
        guard fd >= 0 else {
            throw IOError.flockFailed(errno)
        }
        guard flock(fd, LOCK_EX) == 0 else {
            close(fd)
            throw IOError.flockFailed(errno)
        }
        return fd
    }

    /// Releases the flock and closes the file descriptor.
    static func releaseLock(_ fd: Int32) {
        flock(fd, LOCK_UN)
        close(fd)
    }

    /// Reads and decodes `ext-side.json` from the container.
    ///
    /// Returns nil if the file is absent (treated as empty state by the caller).
    static func readExtSideState(from container: URL) -> ExtSideState? {
        let url = container.appendingPathComponent(extSideFilename)
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder.bridge.decode(ExtSideState.self, from: data)
    }

    /// Atomically writes `state` to `ext-side.json` using a tmp-file + rename.
    static func writeExtSideState(_ state: ExtSideState, to container: URL) throws {
        let encoder = JSONEncoder.bridge
        let data: Data
        do {
            data = try encoder.encode(state)
        } catch {
            throw IOError.writeFailed(error)
        }

        let pid = ProcessInfo.processInfo.processIdentifier
        let tmpName = "\(extSideFilename).tmp.\(pid)"
        let tmpURL = container.appendingPathComponent(tmpName)
        let destURL = container.appendingPathComponent(extSideFilename)

        do {
            try data.write(to: tmpURL, options: .atomic)
        } catch {
            throw IOError.writeFailed(error)
        }

        let result = rename(tmpURL.path, destURL.path)
        guard result == 0 else {
            try? FileManager.default.removeItem(at: tmpURL)
            throw IOError.renameFailed(errno)
        }
    }

    /// Reads and decodes `mac-side.json` from the container.
    ///
    /// Returns nil if the file is absent (bridge composes an empty response).
    static func readMacSideState(from container: URL) -> MacSideState? {
        let url = container.appendingPathComponent(macSideFilename)
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder.bridge.decode(MacSideState.self, from: data)
    }
}
