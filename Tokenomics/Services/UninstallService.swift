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
///
/// Every path is built from `home`, so tests can point the file and preference
/// steps at a temporary folder and throwaway defaults domains. Tests must never
/// call `uninstall()`: it also unregisters the login item, deletes Keychain items
/// and trashes the running bundle, none of which can be redirected. As a backstop
/// it refuses to run inside a test process (see `isRunningUnderTests`).
struct UninstallService: Sendable {

    /// The user's home folder; every removed path lives under it.
    let home: URL
    /// UserDefaults domains to erase. The app only uses `UserDefaults.standard`
    /// (no suites), so live this is just the app's own domain.
    let preferencesDomains: [String]

    static let live = UninstallService(
        home: FileManager.default.homeDirectoryForCurrentUser,
        preferencesDomains: ["com.robstout.tokenomics"]
    )

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "UninstallService")

    /// The items the uninstall window lists under "We'll remove". Cases are in
    /// the window's display order, which is the order its rows check off.
    enum Step: CaseIterable, Sendable {
        /// Login item, support files and preferences.
        case appAndSettings
        /// The browsers' native-messaging manifests.
        case browserConnection
        /// Keychain items Tokenomics created.
        case apiKeys
    }

    /// Runs the full cleanup and moves the app to the Trash, but keeps running so
    /// the window can say it's done. Call `quit()` when the person closes it.
    /// Returns false if the app couldn't be moved to the Trash (everything else
    /// is still removed), so the window can ask them to drag it there instead.
    ///
    /// `progress` is called, off the main thread, as each step's removal
    /// finishes. That's removal order, not display order: the app's own files
    /// (the slowest step, with the private CLI copies) go last, so the window's
    /// first row is the one that waits.
    ///
    /// Order matters: stop our own child processes first and give them a moment
    /// to exit (a half-finished npm install would otherwise keep writing into
    /// `~/.tokenomics-cli` after it's removed), then clean up external state so
    /// it's all gone even if the final bundle move fails. The cleanup runs off the
    /// main thread: deleting the private CLI copies (thousands of files) or
    /// waiting on a Keychain prompt would otherwise freeze the window.
    @MainActor
    func uninstall(progress: @escaping @Sendable (Step) -> Void) async -> Bool {
        // A test that reaches this by mistake would wipe the developer's own
        // install: the login item, Keychain items and bundle can't be redirected.
        guard !Self.isRunningUnderTests else {
            Self.log.error("Refusing to uninstall inside a test process")
            return false
        }
        sweepAgainOnQuit()
        let service = self
        await Task.detached(priority: .userInitiated) {
            Self.stopChildProcesses()
            Self.unregisterLoginItem()
            service.removeBrowserManifests()
            progress(.browserConnection)
            Self.removeKeychainItems()
            progress(.apiKeys)
            Self.fileStepsLock.withLock {
                service.removeSupportFiles()
                service.removePreferences()
            }
            progress(.appAndSettings)
        }.value
        return await Self.trashBundle()
    }

    // MARK: - Test guard

    static var isRunningUnderTests: Bool {
        isTestProcess(
            environment: ProcessInfo.processInfo.environment,
            xcTestLoaded: NSClassFromString("XCTestCase") != nil
        )
    }

    /// XCTest sets the variable when it launches the app as a test host; the
    /// class check also catches a test bundle loaded some other way.
    static func isTestProcess(environment: [String: String], xcTestLoaded: Bool) -> Bool {
        environment["XCTestConfigurationFilePath"] != nil || xcTestLoaded
    }

    /// macOS lets a running app keep going after its bundle is in the Trash,
    /// until it exits here.
    @MainActor
    static func quit() {
        NSApplication.shared.terminate(nil)
    }

    // MARK: - Final sweep

    /// Held while the background cleanup deletes files and settings, so the
    /// sweep at quit never deletes the same folders at the same time.
    private static let fileStepsLock = NSLock()

    /// The app keeps running between the cleanup and the quit (the done screen),
    /// and in that time polling and the browser bridge write their files and
    /// settings again: `cfprefsd` recreates the preferences file, the exporter
    /// recreates its Bridge folder and the app-group container, and an open
    /// onboarding window can start another CLI. Repeating those steps as the app
    /// quits — however it quits — removes them again.
    ///
    /// The quit normally waits for the cleanup (`applicationShouldTerminate`);
    /// the lock covers the one case where it doesn't, a run that hung. If the
    /// cleanup is still deleting after a few seconds, the sweep is skipped
    /// rather than holding up the quit.
    @MainActor
    private func sweepAgainOnQuit() {
        let service = self
        _ = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification,
            object: nil,
            queue: .main
        ) { _ in
            Self.stopChildProcesses()
            guard Self.fileStepsLock.lock(before: Date(timeIntervalSinceNow: 3)) else {
                Self.log.error("Cleanup still running at quit; skipped the final sweep")
                return
            }
            defer { Self.fileStepsLock.unlock() }
            service.removeSupportFiles()
            service.removePreferences()
            service.deleteEmptyPreferencesFilesAfterExit()
        }
    }

    // MARK: - Child processes

    /// Terminates every process this app started that's still running — e.g. a
    /// `codex login` still waiting for its browser sign-in, or an interactive
    /// `gemini` left by onboarding. macOS doesn't stop child processes when their
    /// parent quits, so without this they'd outlive the uninstall, still running
    /// from the deleted `~/.tokenomics-cli`. `Process` starts each child in its
    /// own process group, so signalling the group also reaches its children
    /// (npm's node, the CLI's helpers).
    ///
    /// Signalling only asks them to stop, so this then waits (briefly) until
    /// they've gone; otherwise one could still be writing into
    /// `~/.tokenomics-cli` as it's deleted. One that ignores the signal for
    /// longer than that can still leave a file behind.
    private static func stopChildProcesses() {
        var signalled: [pid_t] = []
        for pid in childProcessIDs() {
            let group = getpgid(pid)
            // Never signal our own group: that would include this app.
            let target = (group == pid && group != getpgrp()) ? -pid : pid
            if kill(target, SIGTERM) == 0 {
                signalled.append(target)
                log.info("Stopped child process \(pid)")
            } else if errno != ESRCH {
                log.error("Couldn't stop child process \(pid): errno \(errno)")
            }
        }
        if !waitForExit(signalled, timeout: 2) {
            log.error("A child process was still running 2s after being stopped")
        }
    }

    /// Returns true once every target is gone, false at the timeout. Targets are
    /// as passed to `kill`: a process ID, or a negated process-group ID.
    static func waitForExit(_ targets: [pid_t], timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        var remaining = targets
        while true {
            // Signal 0 only checks existence; EPERM means it exists but isn't ours.
            remaining = remaining.filter { kill($0, 0) == 0 || errno == EPERM }
            if remaining.isEmpty { return true }
            if Date() >= deadline { return false }
            usleep(50_000)
        }
    }

    private static func childProcessIDs() -> [pid_t] {
        let me = getpid()
        let count = proc_listchildpids(me, nil, 0)
        guard count > 0 else { return [] }
        // Room for children started between the two calls.
        var pids = [pid_t](repeating: 0, count: Int(count) + 16)
        let filled = proc_listchildpids(me, &pids, Int32(pids.count * MemoryLayout<pid_t>.size))
        guard filled > 0 else { return [] }
        return pids.prefix(Int(filled)).filter { $0 > 0 }
    }

    // MARK: - Login item

    /// Only unregisters when there's something registered: unregistering a login
    /// item that was never turned on fails with an error that means nothing.
    private static func unregisterLoginItem() {
        let service = SMAppService.mainApp
        switch service.status {
        case .enabled, .requiresApproval:
            do {
                try service.unregister()
                log.info("Unregistered login item")
            } catch {
                log.error("Login-item unregister failed: \(error.localizedDescription)")
            }
        case .notRegistered, .notFound:
            log.info("No login item to unregister")
        @unknown default:
            log.info("Unknown login-item status; leaving it alone")
        }
    }

    // MARK: - Browser manifests

    func removeBrowserManifests() {
        NMHManifestInstaller.removeAll(appSupportURL: library.appendingPathComponent("Application Support"))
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
            let status = SecItemDelete(query as CFDictionary)
            if status != errSecSuccess && status != errSecItemNotFound {
                log.error("Keychain delete failed for \(service): OSStatus \(status)")
            }
        }
        log.info("Removed Tokenomics-owned Keychain items")
    }

    // MARK: - Support files

    private var library: URL { home.appendingPathComponent("Library") }

    /// Everything on disk Tokenomics created, other than the browser manifests.
    ///
    /// Not listed: `~/Library/Containers/com.robstout.tokenomics.widgets`, the
    /// widget extension's sandbox. macOS (Sonoma and later) protects every app's
    /// container from other apps, so removing it fails with "Operation not
    /// permitted", and touching it can even raise a "would like to access data
    /// from other apps" prompt mid-uninstall. macOS never removes containers
    /// itself either; it holds only the widget's own system bookkeeping.
    ///
    /// Not listed either: the preferences file. Deleting it under `cfprefsd`
    /// doesn't erase the settings (they're cached and written back); see
    /// `removePreferences()`.
    var supportFilePaths: [URL] {
        [
            library.appendingPathComponent("Caches/com.robstout.tokenomics"),
            // Only exists if an early sandboxed build ran; the current app isn't sandboxed.
            library.appendingPathComponent("Containers/com.robstout.tokenomics"),
            library.appendingPathComponent("Group Containers/group.com.robstout.tokenomics"),
            library.appendingPathComponent("HTTPStorages/com.robstout.tokenomics"),
            // URLSession's cookie store, a file next to the folder above.
            library.appendingPathComponent("HTTPStorages/com.robstout.tokenomics.binarycookies"),
            library.appendingPathComponent("Application Support/Tokenomics"),
            library.appendingPathComponent("Logs/Tokenomics"),
            // Tokenomics' private copies of the Codex/Gemini CLIs. Nothing else runs
            // them (the folder is never added to the user's PATH), and the tools keep
            // their history and settings in ~/.codex and ~/.gemini, which stay.
            home.appendingPathComponent(".tokenomics-cli"),
        ]
    }

    func removeSupportFiles() {
        let fm = FileManager.default
        for url in supportFilePaths {
            guard fm.fileExists(atPath: url.path) else { continue }
            do {
                try fm.removeItem(at: url)
                Self.log.info("Removed \(url.lastPathComponent)")
            } catch {
                Self.log.error("Failed to remove \(url.path): \(error.localizedDescription)")
            }
        }
    }

    // MARK: - Preferences

    /// Erases the settings through `cfprefsd`, which owns them. Deleting the
    /// plist file directly isn't enough: `cfprefsd` keeps the values cached and
    /// writes them back the next time the app saves anything.
    ///
    /// Erasing makes `cfprefsd` write an empty `{}` plist later. That file is
    /// only deleted on a later pass, once the domain is already empty: deleting
    /// it straight away races that write. See also
    /// `deleteEmptyPreferencesFilesAfterExit()`.
    func removePreferences() {
        let defaults = UserDefaults.standard
        for domain in preferencesDomains {
            if defaults.persistentDomain(forName: domain)?.isEmpty == false {
                defaults.removePersistentDomain(forName: domain)
            } else {
                removeEmptyPreferencesFile(for: domain)
            }
        }
        Self.log.info("Removed preferences")
    }

    private func preferencesFile(for domain: String) -> URL {
        library.appendingPathComponent("Preferences/\(domain).plist")
    }

    private func removeEmptyPreferencesFile(for domain: String) {
        let file = preferencesFile(for: domain)
        guard let data = try? Data(contentsOf: file),
              let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              plist.isEmpty else { return }
        do {
            try FileManager.default.removeItem(at: file)
        } catch {
            Self.log.error("Failed to remove the empty preferences file: \(error.localizedDescription)")
        }
    }

    /// The sweep at quit usually has to erase the settings again (anything the
    /// app saved after the cleanup, even a window position, brings the domain
    /// back), and `cfprefsd` writes the emptied file only after the app has
    /// exited: about five to six seconds later, measured. Nothing inside the app
    /// can delete it, so a short shell loop that outlives the app watches for
    /// it and deletes it. It deletes a file only while it holds no settings at
    /// all (`{}`), and gives up after 30 seconds.
    private func deleteEmptyPreferencesFilesAfterExit() {
        let files = preferencesDomains.map(preferencesFile(for:))
        guard !files.isEmpty else { return }
        do {
            try Self.startEmptyPreferencesFileWatcher(files: files, polls: 120)
        } catch {
            Self.log.error("Couldn't start the preferences-file cleanup: \(error.localizedDescription)")
        }
    }

    /// Checks every quarter second, `polls` times. The paths are arguments, not
    /// part of the script, so no path is ever interpreted by the shell.
    @discardableResult
    static func startEmptyPreferencesFileWatcher(files: [URL], polls: Int) throws -> Process {
        let script = """
            polls=$1
            shift
            i=0
            while [ $i -lt "$polls" ]; do
              for f in "$@"; do
                if [ "$(/usr/bin/plutil -convert json -o - "$f" 2>/dev/null)" = "{}" ]; then
                  /bin/rm -f "$f"
                fi
              done
              /bin/sleep 0.25
              i=$((i+1))
            done
            """
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", script, "sh", String(polls)] + files.map(\.path)
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        return process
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
