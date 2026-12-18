import Foundation
import Security
import os

/// Outcome of looking for Claude Code's OAuth access token.
enum ClaudeCredentialRead: Sendable, Equatable {
    case found(accessToken: String)
    /// No credentials file and no keychain item — Claude Code isn't signed in here.
    case notFound
    /// A keychain item exists but macOS hasn't authorized Tokenomics to read it.
    /// Reading it would show a password dialog, so background callers stop here.
    case needsAuthorization
    /// The only token available is one the API already rejected (an OAuth access token
    /// never becomes valid again). Claude Code must run to refresh it.
    case staleToken
}

extension ClaudeCredentialRead {
    /// Case name only — safe to log (never the token).
    var logLabel: String {
        switch self {
        case .found: return "found"
        case .notFound: return "notFound"
        case .needsAuthorization: return "needsAuthorization"
        case .staleToken: return "staleToken"
        }
    }
}

/// Reads the OAuth credentials stored by Claude Code: the credentials file
/// (~/.claude/.credentials.json) first, then the legacy-keychain item
/// "Claude Code-credentials".
///
/// Why the keychain read is careful: when Claude Code re-logs in it rewrites that
/// item, and its access-control list no longer matches us (also true after a
/// rebuild with a different code signature). Every read then pops a macOS password
/// dialog. So background reads must be *silent*, and the one interactive read only
/// happens when the user explicitly asks for it.
///
/// Both reads try Apple's `security` tool first, which avoids the dialog entirely
/// (see `readViaSecurityTool`); the direct read is the fallback.
enum KeychainService {
    private static let serviceName = "Claude Code-credentials"
    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "KeychainService")

    private static let credentialsFileURL: URL = {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".claude/.credentials.json")
    }()

    /// `SecKeychainSetUserInteractionAllowed` is process-global, so every Claude
    /// keychain read (silent and interactive) runs on this one serial queue. That
    /// guarantees the flag is never flipped while another read is in flight, and
    /// keeps a blocking password dialog off the cooperative thread pool.
    private static let keychainQueue = DispatchQueue(
        label: "com.robstout.tokenomics.claude-keychain",
        qos: .userInitiated
    )

    // MARK: - Public API

    /// Never shows UI. Credentials file, then the keychain with interaction disabled.
    ///
    /// `excluding`: every token the API has rejected. If the credentials file still holds
    /// one of them it would shadow a fresher keychain item, so skip it.
    static func readSilently(excluding rejectedTokens: Set<String> = []) async -> ClaudeCredentialRead {
        if let token = readTokenFromFile(), !rejectedTokens.contains(token) {
            log.debug("silent read satisfied by credentials file")
            return .found(accessToken: token)
        }
        return await onKeychainQueue { readKeychain(interactionAllowed: false) }
    }

    /// May show ONE macOS authorization dialog. Call only in response to a user action.
    ///
    /// `excluding`: same as `readSilently` — a rejected file token must not stop us from
    /// reaching the keychain, otherwise "Allow Access" would never show its dialog.
    static func readInteractively(excluding rejectedTokens: Set<String> = []) async -> ClaudeCredentialRead {
        if let token = readTokenFromFile(), !rejectedTokens.contains(token) { return .found(accessToken: token) }
        return await onKeychainQueue { readKeychain(interactionAllowed: true) }
    }

    /// True if `token` is what the credentials file currently holds. The store uses it
    /// to avoid pinning a file-sourced token to the keychain item's version.
    static func isTokenFromFile(_ token: String) -> Bool {
        readTokenFromFile() == token
    }

    /// When Claude Code last wrote the keychain item, or nil if unknown/absent. The
    /// store uses it as the item's "version" to tell "same dead token" from "Claude
    /// Code re-logged in". Metadata-only queries never prompt (verified), so unlike the
    /// data read this doesn't need the interaction-disabled window; it still shares the
    /// serial queue so it can't interleave with a read that flips that global flag.
    ///
    /// With several items it reports the one reads try first (see `preferredItem`),
    /// not whichever macOS happens to list first.
    static func itemModificationDate() async -> Date? {
        await withCheckedContinuation { continuation in
            keychainQueue.async {
                let items = listItems() ?? []
                continuation.resume(returning: preferredItem(in: items, currentUser: NSUserName())?.modificationDate)
            }
        }
    }

    // MARK: - Queue bridge

    private static func onKeychainQueue(
        _ work: @escaping @Sendable () -> ClaudeCredentialRead
    ) async -> ClaudeCredentialRead {
        await withCheckedContinuation { continuation in
            keychainQueue.async { continuation.resume(returning: work()) }
        }
    }

    // MARK: - Choosing among items

    /// Attributes of one "Claude Code-credentials" item. Never holds its data.
    struct ItemInfo: Sendable, Equatable {
        let account: String
        let modificationDate: Date?
    }

    /// Claude Code stores its sign-in under the macOS user name, but a Claude Code
    /// process that ran without one can leave a second, tokenless item (account
    /// "unknown") that macOS returns first for a service-only lookup. So: the current
    /// user's item first, then the other accounts newest first; the first usable token
    /// wins.
    ///
    /// A denial (`.needsAuthorization`) stops the search instead of moving on to
    /// another account: the caller must see it to offer Allow Access, and in an
    /// interactive read each further item could show another dialog. Only `.notFound`
    /// (missing, or present without a usable token) moves on.
    ///
    /// `listed` is called only when the current user's item doesn't settle it, so the
    /// common case costs one read, as before. nil from it means the listing failed;
    /// then we fall back to the old service-only read (`read(nil)`).
    static func resolve(
        currentUser: String,
        listed: () -> [ItemInfo]?,
        read: (_ account: String?) -> ClaudeCredentialRead
    ) -> ClaudeCredentialRead {
        let mine = read(currentUser)
        guard mine == .notFound else { return mine }
        guard let items = listed() else { return read(nil) }
        for account in otherAccounts(in: items, currentUser: currentUser) {
            let result = read(account)
            if result != .notFound { return result }
        }
        return .notFound
    }

    /// Accounts other than the current user's, newest first. Undated items go last.
    static func otherAccounts(in items: [ItemInfo], currentUser: String) -> [String] {
        items
            .filter { $0.account != currentUser }
            .sorted { ($0.modificationDate ?? .distantPast) > ($1.modificationDate ?? .distantPast) }
            .map(\.account)
    }

    /// The item a read tries first: the current user's, else the newest.
    static func preferredItem(in items: [ItemInfo], currentUser: String) -> ItemInfo? {
        if let mine = items.first(where: { $0.account == currentUser }) { return mine }
        return items.max { ($0.modificationDate ?? .distantPast) < ($1.modificationDate ?? .distantPast) }
    }

    /// Must run on `keychainQueue`.
    private static func readKeychain(interactionAllowed: Bool) -> ClaudeCredentialRead {
        let currentUser = NSUserName()
        return resolve(
            currentUser: currentUser,
            listed: {
                let items = listItems()
                // Counts only: account names stay out of the log.
                log.info("current user's item gave no token; \(items?.count ?? -1) item(s) listed")
                return items
            },
            read: { account in
                let label = account == nil ? "any account" : (account == currentUser ? "current user" : "other account")
                return readViaSecurityTool(account: account, label: label)
                    ?? readKeychainItem(account: account, label: label, interactionAllowed: interactionAllowed)
            }
        )
    }

    /// Attributes only (no data), so this never shows a dialog. nil if the query
    /// failed for a reason other than "no items". Must run on `keychainQueue`.
    private static func listItems() -> [ItemInfo]? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            let rows = result as? [[String: Any]] ?? []
            return rows.map {
                ItemInfo(
                    account: $0[kSecAttrAccount as String] as? String ?? "",
                    modificationDate: $0[kSecAttrModificationDate as String] as? Date
                )
            }
        case errSecItemNotFound:
            return []
        default:
            log.error("keychain item listing failed with status \(status)")
            return nil
        }
    }

    // MARK: - Credentials File

    private static func readTokenFromFile() -> String? {
        guard let data = try? Data(contentsOf: credentialsFileURL) else { return nil }
        // Claude Code 2.1.x stopped writing `claudeAiOauth` to this file (it lives
        // in the keychain only — the file holds `mcpOAuth` instead), so a missing
        // key is normal; we just fall through to the keychain.
        return parseAccessToken(from: data)
    }

    // MARK: - Apple's `security` tool

    /// Exit code `security find-generic-password` uses for "no such item".
    private static let securityToolItemNotFound: Int32 = 44

    /// Reads the item through /usr/bin/security, the tool Claude Code itself uses to
    /// write and read it. That makes the tool part of the item's access list and its
    /// "apple-tool:" partition, so this read never shows a dialog. A direct read can't
    /// say the same: each time Claude Code refreshes its login it rewrites the item,
    /// which resets the partition list and wipes the user's "Always Allow".
    ///
    /// Returns nil when the tool can't answer, so the caller falls back to the direct
    /// read. Must run on `keychainQueue`.
    private static func readViaSecurityTool(account: String?, label: String) -> ClaudeCredentialRead? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/security")
        var arguments = ["find-generic-password", "-s", serviceName]
        if let account { arguments += ["-a", account] }
        process.arguments = arguments + ["-w"]
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            log.error("security tool failed to launch: \(error.localizedDescription, privacy: .public)")
            return nil
        }

        // If the item's access list ever lacked the tool, it would sit waiting on a
        // dialog. Background reads must never do that, so give up after a few seconds.
        let pid = process.processIdentifier
        let timeout = DispatchWorkItem { kill(pid, SIGTERM) }
        DispatchQueue.global().asyncAfter(deadline: .now() + 5, execute: timeout)
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        timeout.cancel()

        let exitCode = process.terminationReason == .exit ? process.terminationStatus : -1
        let read = mapSecurityTool(exitCode: exitCode, output: data)
        log.info("security tool read (\(label, privacy: .public)): exit \(exitCode) → \(read?.logLabel ?? "fallback", privacy: .public)")
        return read
    }

    /// Pure exit-code → result mapping, unit-testable without running the tool.
    /// nil means "no answer, try the direct read".
    static func mapSecurityTool(exitCode: Int32, output: Data) -> ClaudeCredentialRead? {
        switch exitCode {
        case 0:
            guard let token = parseAccessToken(from: output) else { return nil }
            return .found(accessToken: token)
        case securityToolItemNotFound:
            return .notFound
        default:
            return nil
        }
    }

    // MARK: - Keychain

    /// Must run on `keychainQueue`.
    private static func readKeychainItem(account: String?, label: String, interactionAllowed: Bool) -> ClaudeCredentialRead {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: serviceName,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        if let account { query[kSecAttrAccount as String] = account }

        var result: AnyObject?
        var status: OSStatus
        if interactionAllowed {
            status = SecItemCopyMatching(query as CFDictionary, &result)
        } else {
            // The only mechanism that actually suppresses the legacy-keychain ACL
            // dialog (verified on macOS 26): LAContext.interactionNotAllowed and
            // kSecUseAuthenticationUIFail both still show it. The API is deprecated
            // and process-global, hence the serial queue, the minimal window, and
            // the deferred restore.
            var previous = DarwinBoolean(true)
            SecKeychainGetUserInteractionAllowed(&previous)
            SecKeychainSetUserInteractionAllowed(false)
            defer { SecKeychainSetUserInteractionAllowed(previous.boolValue) }
            status = SecItemCopyMatching(query as CFDictionary, &result)
        }
        let read = map(status: status, data: result as? Data)
        log.info("keychain read (\(interactionAllowed ? "interactive" : "silent", privacy: .public), \(label, privacy: .public)) OSStatus \(status) → \(read.logLabel, privacy: .public)")
        return read
    }

    /// Pure status → result mapping, separated so it's unit-testable without a keychain.
    static func map(status: OSStatus, data: Data?) -> ClaudeCredentialRead {
        switch status {
        case errSecSuccess:
            guard let data, let token = parseAccessToken(from: data) else {
                log.info("keychain item present but contains no usable access token")
                return .notFound
            }
            return .found(accessToken: token)
        case errSecItemNotFound:
            return .notFound
        case errSecAuthFailed, errSecInteractionNotAllowed, errSecUserCanceled:
            return .needsAuthorization
        default:
            // Unknown failure: treat as "needs authorization" — a tap shows at most one
            // dialog, whereas .notFound would send the user through a needless re-login.
            log.error("keychain read failed with unexpected status \(status)")
            return .needsAuthorization
        }
    }

    // MARK: - Parsing

    /// Accepts the JSON blob Claude Code stores, with a legacy string-scan fallback
    /// for older item formats. Only the access token is kept — we never hold
    /// Claude Code's refresh token.
    static func parseAccessToken(from data: Data) -> String? {
        if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let oauth = json["claudeAiOauth"] as? [String: Any],
           let token = oauth["accessToken"] as? String,
           token.hasPrefix("sk-ant-") {
            return token
        }

        guard let raw = String(data: data, encoding: .utf8),
              let startRange = raw.range(of: "\"accessToken\":\""),
              let endQuote = raw[startRange.upperBound...].firstIndex(of: "\"") else {
            return nil
        }
        let token = String(raw[startRange.upperBound..<endQuote])
        return token.hasPrefix("sk-ant-") ? token : nil
    }
}
