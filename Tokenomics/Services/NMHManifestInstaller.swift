import Foundation
import os

// MARK: - NMHManifestInstaller

/// Installs the Native Messaging Host manifest for `com.tokenomics.bridge` into
/// all supported Chromium browser config directories.
///
/// This type is a struct because installation is idempotent and requires no
/// mutable state. Call `installAll()` on every Mac app launch.
struct NMHManifestInstaller {

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "NMHManifestInstaller")

    /// Name of the manifest file written to each browser's NativeMessagingHosts directory.
    static let manifestFileName = "com.tokenomics.bridge.json"

    /// The NMH name string used in the manifest and by the extension.
    static let hostName = "com.tokenomics.bridge"

    /// Extension IDs allowed to launch the bridge in every build: the Chrome Web
    /// Store and Edge Add-ons listings.
    static let storeOrigins = [
        "chrome-extension://nolficmmhjkgmoclepbclpmefilhlejl/", // Chrome Web Store
        "chrome-extension://akeboakoapnlcliaebljgefnihpmohhk/", // Edge Add-ons
    ]

    /// ID of unpacked builds, derived from the `key` in extension/src/manifest.json.
    /// That key is public, so anyone can load an extension with this ID: only
    /// Debug builds allow it (audit C8).
    static let devOrigin = "chrome-extension://gcjaebikgcbccgbnbcimccflcgoeefio/"

    /// A pure function of the flag so tests (which only build Debug) can check the
    /// Release list too.
    static func allowedOrigins(includeDev: Bool) -> [String] {
        includeDev ? storeOrigins + [devOrigin] : storeOrigins
    }

    #if DEBUG
    static let allowsDevOrigin = true
    #else
    static let allowsDevOrigin = false
    #endif

    /// The list this build writes. The manifest is rewritten on every launch when
    /// its bytes differ, so a manifest left by an older build that allowed the dev
    /// ID is replaced by the first Release launch.
    static var allowedOrigins: [String] { allowedOrigins(includeDev: allowsDevOrigin) }

    // MARK: - Result Types

    /// Outcome of a single-browser manifest install attempt.
    enum BrowserResult {
        case written
        case unchanged
        case skipped
        case failed(Error)
    }

    /// Aggregate result across all supported browsers.
    struct InstallResult {
        var written: Int = 0
        var unchanged: Int = 0
        var skipped: Int = 0
        var failed: Int = 0
        var perBrowser: [(browserName: String, result: BrowserResult)] = []

        enum SkipReason {
            /// Running from a translocated DMG — bundle path is ephemeral.
            case translocated
        }
    }

    // MARK: - Browser Paths

    /// Returns all (browserName, manifestURL) pairs for supported browsers.
    /// Tests can iterate this to verify path computation independently.
    static func browserManifestURLs(appSupportURL: URL) -> [(browserName: String, url: URL)] {
        let relPaths: [(String, String)] = [
            ("Google Chrome",       "Google/Chrome/NativeMessagingHosts"),
            ("Google Chrome Beta",  "Google/Chrome Beta/NativeMessagingHosts"),
            ("Google Chrome Canary","Google/Chrome Canary/NativeMessagingHosts"),
            ("Microsoft Edge",      "Microsoft Edge/NativeMessagingHosts"),
            ("Brave",               "BraveSoftware/Brave-Browser/NativeMessagingHosts"),
            ("Vivaldi",             "Vivaldi/NativeMessagingHosts"),
            ("Opera",               "com.operasoftware.Opera/NativeMessagingHosts"),
            ("Arc",                 "Arc/NativeMessagingHosts"),
        ]
        return relPaths.map { name, rel in
            (name, appSupportURL.appendingPathComponent(rel).appendingPathComponent(manifestFileName))
        }
    }

    /// Further Chromium channels, written ONLY when the browser's user-data folder
    /// already exists (so nothing is created for a browser that isn't installed).
    ///
    /// Chromium reads user-level host manifests from `<user data dir>/NativeMessagingHosts`
    /// (`chrome::DIR_USER_NATIVE_MESSAGING` in chromium/src chrome/common/chrome_paths.cc).
    /// User-data folder names come from the vendors:
    /// - Chrome Dev, Chromium: chromium/src docs/user_data_dir.md
    /// - Edge Beta / Dev / Canary: Microsoft Edge docs, "Native messaging" (macOS:
    ///   `~/Library/Application Support/Microsoft Edge {Channel_Name}/NativeMessagingHosts/`)
    /// - Brave Beta / Nightly: brave-core build/config.gni
    ///   (`BraveSoftware/Brave-Browser` + `-Beta` / `-Nightly`)
    /// - Arc keeps its profiles in `Arc/User Data`, so by the Chromium rule above that's
    ///   where it looks; the older `Arc/NativeMessagingHosts` entry stays until verified live.
    static func channelManifestURLs(appSupportURL: URL) -> [(browserName: String, url: URL)] {
        let userDataDirs: [(String, String)] = [
            ("Chromium",              "Chromium"),
            ("Google Chrome Dev",     "Google/Chrome Dev"),
            ("Microsoft Edge Beta",   "Microsoft Edge Beta"),
            ("Microsoft Edge Dev",    "Microsoft Edge Dev"),
            ("Microsoft Edge Canary", "Microsoft Edge Canary"),
            ("Brave Beta",            "BraveSoftware/Brave-Browser-Beta"),
            ("Brave Nightly",         "BraveSoftware/Brave-Browser-Nightly"),
            ("Arc (User Data)",       "Arc/User Data"),
        ]
        return userDataDirs.map { name, dir in
            (name, appSupportURL.appendingPathComponent(dir)
                .appendingPathComponent("NativeMessagingHosts")
                .appendingPathComponent(manifestFileName))
        }
    }

    /// Every manifest path this installer can write: the main browsers plus the extra
    /// channels. The uninstaller removes exactly this list, so a path added to either
    /// group is removed too.
    static func allManifestURLs(appSupportURL: URL) -> [(browserName: String, url: URL)] {
        browserManifestURLs(appSupportURL: appSupportURL) + channelManifestURLs(appSupportURL: appSupportURL)
    }

    // MARK: - Install

    /// Writes the NMH manifest to every supported browser's NativeMessagingHosts directory.
    ///
    /// - Returns: An `InstallResult` with per-browser outcomes.
    /// - Throws: Only if the App Support URL cannot be resolved (extremely unlikely).
    @discardableResult
    static func installAll() throws -> InstallResult {
        // Translocation guard: the bundle lives at an ephemeral path when the user
        // runs directly from a mounted DMG without copying to /Applications.
        // Writing a manifest at that path would break the host as soon as the disk
        // image is unmounted.
        if Bundle.main.bundleURL.path.contains("/AppTranslocation/") {
            log.warning("Running under App Translocation — skipping NMH manifest install")
            var result = InstallResult()
            result.skipped = 1 // sentinel: one skip entry to signal translocation
            return result
        }

        guard let appSupportURL = FileManager.default.urls(
            for: .applicationSupportDirectory,
            in: .userDomainMask
        ).first else {
            throw NMHInstallError.appSupportDirectoryUnavailable
        }

        let bridgePath = Bundle.main.bundleURL
            .appendingPathComponent("Contents/Helpers/TokenomicsBridge")
            .path

        let result = install(appSupportURL: appSupportURL, bridgePath: bridgePath)
        log.info("NMH manifest install: written=\(result.written) unchanged=\(result.unchanged) failed=\(result.failed)")
        return result
    }

    /// The install itself, against any Application Support folder (tests pass a temp one).
    /// Main browsers get their folder created up front; extra channels only if installed.
    static func install(
        appSupportURL: URL,
        bridgePath: String,
        origins: [String] = allowedOrigins
    ) -> InstallResult {
        let manifestContent = buildManifestContent(bridgePath: bridgePath, origins: origins)
        var result = InstallResult()

        let channels = channelManifestURLs(appSupportURL: appSupportURL).map { (entry: $0, onlyIfInstalled: true) }
        let main = browserManifestURLs(appSupportURL: appSupportURL).map { (entry: $0, onlyIfInstalled: false) }
        for (entry, onlyIfInstalled) in main + channels {
            let userDataDir = entry.url.deletingLastPathComponent().deletingLastPathComponent()
            let browserResult: BrowserResult
            if onlyIfInstalled, !FileManager.default.fileExists(atPath: userDataDir.path) {
                browserResult = .skipped
            } else {
                browserResult = installManifest(to: entry.url, content: manifestContent, browserName: entry.browserName)
            }
            result.perBrowser.append((browserName: entry.browserName, result: browserResult))
            switch browserResult {
            case .written:   result.written += 1
            case .unchanged: result.unchanged += 1
            case .skipped:   result.skipped += 1
            case .failed:    result.failed += 1
            }
        }
        return result
    }

    // MARK: - Uninstall

    /// Removes the NMH manifest from every supported browser's NativeMessagingHosts
    /// directory. Best-effort: missing files are ignored. Used by the in-app
    /// uninstaller so non-Homebrew users don't leave orphaned manifests (which
    /// would point at a now-deleted bridge binary) behind in each browser.
    ///
    /// `installAll()` creates these folders even for browsers that aren't
    /// installed, so this also removes the folders it emptied, up to (never
    /// including) `appSupportURL`.
    static func removeAll(appSupportURL: URL) {
        for (browserName, manifestURL) in allManifestURLs(appSupportURL: appSupportURL) {
            if FileManager.default.fileExists(atPath: manifestURL.path) {
                do {
                    try FileManager.default.removeItem(at: manifestURL)
                    log.info("Removed NMH manifest for \(browserName)")
                } catch {
                    log.error("Failed to remove NMH manifest for \(browserName): \(error)")
                }
            }
            removeEmptyFolders(from: manifestURL.deletingLastPathComponent(), upTo: appSupportURL)
        }
    }

    /// Walks up from `folder`, removing each folder that is empty, and stops at
    /// the first one that isn't (a browser that's really installed keeps its
    /// data there) or at `root`. `rmdir` only ever removes an empty folder, so
    /// a browser's files, or another app's manifest, can't be deleted by this.
    private static func removeEmptyFolders(from folder: URL, upTo root: URL) {
        let rootPath = root.standardizedFileURL.path
        var current = folder.standardizedFileURL
        while current.path.hasPrefix(rootPath + "/"), rmdir(current.path) == 0 {
            current = current.deletingLastPathComponent()
        }
    }

    // MARK: - Private Helpers

    private static func installManifest(
        to url: URL,
        content: Data,
        browserName: String
    ) -> BrowserResult {
        let dir = url.deletingLastPathComponent()

        // Create parent directory if absent (browser not installed yet — safe to pre-create)
        if !FileManager.default.fileExists(atPath: dir.path) {
            do {
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            } catch {
                log.error("Cannot create NativeMessagingHosts dir for \(browserName): \(error)")
                return .failed(error)
            }
        }

        // Idempotency check: if the existing file matches exactly, skip the write.
        if let existing = try? Data(contentsOf: url), existing == content {
            return .unchanged
        }

        do {
            try content.write(to: url, options: .atomic)
            log.info("Wrote NMH manifest for \(browserName) at \(url.path)")
            return .written
        } catch {
            log.error("Failed to write NMH manifest for \(browserName): \(error)")
            return .failed(error)
        }
    }

    private static func buildManifestContent(bridgePath: String, origins: [String]) -> Data {
        // Build as a Dictionary so keys are always sorted (via JSONSerialization options)
        // producing a stable byte sequence for the idempotency check.
        let manifest: [String: Any] = [
            "name": hostName,
            "description": "Tokenomics Web Companion bridge",
            "path": bridgePath,
            "type": "stdio",
            "allowed_origins": origins,
        ]
        // JSONSerialization with sortedKeys produces a deterministic byte sequence.
        let data = try? JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
        return data ?? Data()
    }
}

// MARK: - Errors

enum NMHInstallError: Error {
    case appSupportDirectoryUnavailable
}
