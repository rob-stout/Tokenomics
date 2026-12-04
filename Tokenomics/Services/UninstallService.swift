import AppKit
import Foundation
import ServiceManagement
import os

/// One-click, no-Terminal uninstaller for non-technical users.
///
/// Drag-to-Trash leaves a tail behind: the login-item registration, eight
/// browser native-messaging manifests, the app-group container, caches, prefs,
/// and any Keychain items we created. Homebrew users get this cleanup via the
/// cask's `zap` stanza (`brew uninstall --zap`), but DMG users have no Terminal.
/// This service does the same cleanup from inside the app, then moves the app
/// bundle itself to the Trash and quits.
///
/// IMPORTANT: the app is *not* sandboxed (see Tokenomics.entitlements), which is
/// what lets it reach the browser manifests and the bundle in /Applications.
enum UninstallService {

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "UninstallService")

    /// Runs the full cleanup and moves the app to the Trash, but keeps running so
    /// the window can say it's done. Call `quit()` when the person closes it.
    /// Returns false if the app couldn't be moved to the Trash (everything else
    /// is still removed), so the window can ask them to drag it there instead.
    ///
    /// Order matters: clean up external state (login item, manifests, Keychain,
    /// support files) *first* so it's all gone even if the final bundle move fails.
    @MainActor
    static func uninstall() async -> Bool {
        unregisterLoginItem()
        NMHManifestInstaller.removeAll()
        removeKeychainItems()
        removeSupportFiles()
        return await trashBundle()
    }

    /// macOS lets a running app keep going after its bundle is in the Trash,
    /// until it exits here.
    @MainActor
    static func quit() {
        NSApplication.shared.terminate(nil)
    }

    // MARK: - Login item

    private static func unregisterLoginItem() {
        do {
            try SMAppService.mainApp.unregister()
            log.info("Unregistered login item")
        } catch {
            // Already-unregistered or user-denied — nothing actionable.
            log.error("Login-item unregister failed: \(error.localizedDescription)")
        }
    }

    // MARK: - Keychain

    /// The generic-password Keychain services Tokenomics *created* — the Copilot
    /// PAT and per-provider API keys, all under the `com.robstout.tokenomics`
    /// prefix. Deliberately excludes `Claude Code-credentials`, which belongs to
    /// Claude Code and is merely read by us — deleting it would sign the user out
    /// of Claude Code. Static + internal so it can be unit-tested.
    static var keychainServicesToRemove: [String] {
        ["com.robstout.tokenomics.github-pat"]
            + ProviderId.allCases.map { "com.robstout.tokenomics.apikey.\($0.rawValue)" }
    }

    private static func removeKeychainItems() {
        for service in keychainServicesToRemove {
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service
            ]
            SecItemDelete(query as CFDictionary) // errSecItemNotFound is fine
        }
        log.info("Removed Tokenomics-owned Keychain items")
    }

    // MARK: - Support files

    private static func removeSupportFiles() {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser
        let lib = home.appendingPathComponent("Library")

        let paths: [URL] = [
            lib.appendingPathComponent("Preferences/com.robstout.tokenomics.plist"),
            lib.appendingPathComponent("Caches/com.robstout.tokenomics"),
            lib.appendingPathComponent("Containers/com.robstout.tokenomics"),
            lib.appendingPathComponent("Containers/com.robstout.tokenomics.widgets"),
            lib.appendingPathComponent("Group Containers/group.com.robstout.tokenomics"),
            lib.appendingPathComponent("HTTPStorages/com.robstout.tokenomics"),
            lib.appendingPathComponent("Application Support/Tokenomics"),
            lib.appendingPathComponent("Logs/Tokenomics"),
            // Tokenomics' private copies of the Codex/Gemini CLIs. Nothing else runs
            // them (the folder is never added to the user's PATH), and the tools keep
            // their history and settings in ~/.codex and ~/.gemini, which stay.
            home.appendingPathComponent(".tokenomics-cli"),
        ]

        for url in paths {
            guard fm.fileExists(atPath: url.path) else { continue }
            do {
                try fm.removeItem(at: url)
                log.info("Removed \(url.lastPathComponent)")
            } catch {
                log.error("Failed to remove \(url.path): \(error.localizedDescription)")
            }
        }
    }

    // MARK: - Bundle

    /// Moves the running .app to the Trash. macOS permits moving a running
    /// bundle — the process keeps executing from the relocated copy.
    @MainActor
    private static func trashBundle() async -> Bool {
        let bundleURL = Bundle.main.bundleURL
        do {
            try await NSWorkspace.shared.recycle([bundleURL])
            log.info("Moved app bundle to Trash")
            return true
        } catch {
            log.error("Could not move app to Trash: \(error.localizedDescription)")
            return false
        }
    }
}
