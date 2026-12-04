import XCTest
@testable import Tokenomics

/// Regression tests for the in-app uninstaller's cleanup targets.
///
/// The highest-risk part isn't deleting too little — it's deleting too much.
/// Tokenomics only *reads* Claude Code's Keychain item (`Claude Code-credentials`);
/// the uninstaller must never remove it, or it would sign the user out of Claude
/// Code. These lock the service list down to Tokenomics-owned items.
final class UninstallServiceTests: XCTestCase {

    func testNeverTargetsClaudeCodeCredentials() {
        XCTAssertFalse(
            UninstallService.keychainServicesToRemove.contains("Claude Code-credentials"),
            "Uninstaller must not delete Claude Code's own Keychain item."
        )
    }

    func testAllTargetsAreTokenomicsOwned() {
        for service in UninstallService.keychainServicesToRemove {
            XCTAssertTrue(
                service.hasPrefix("com.robstout.tokenomics"),
                "Unexpected non-Tokenomics Keychain service in removal list: \(service)"
            )
        }
    }

    func testIncludesCopilotPATService() {
        XCTAssertTrue(UninstallService.keychainServicesToRemove
            .contains("com.robstout.tokenomics.github-pat"))
    }

    func testIncludesAPIKeyServicesForApiKeyProviders() {
        // The API-key providers (Stability, Runway, ElevenLabs) store keys we own.
        for provider in [ProviderId.stableDiffusion, .runway, .elevenlabs] {
            XCTAssertTrue(
                UninstallService.keychainServicesToRemove
                    .contains("com.robstout.tokenomics.apikey.\(provider.rawValue)"),
                "Missing API-key service for \(provider.rawValue)"
            )
        }
    }

    func testNoDuplicateServices() {
        let services = UninstallService.keychainServicesToRemove
        XCTAssertEqual(services.count, Set(services).count)
    }

    // MARK: - Browser manifest coverage

    func testManifestRemovalCoversEveryInstalledBrowserPath() {
        // removeAll() iterates the same browserManifestURLs the installer writes,
        // so the orphan-manifest cleanup can't silently miss a browser.
        let tmp = URL(fileURLWithPath: NSTemporaryDirectory())
        let urls = NMHManifestInstaller.browserManifestURLs(appSupportURL: tmp)
        XCTAssertEqual(urls.count, 8, "Expected manifests for all 8 supported browsers.")
        for (_, url) in urls {
            XCTAssertEqual(url.lastPathComponent, NMHManifestInstaller.manifestFileName)
        }
    }
}

// MARK: - Files on disk

/// Runs the file steps against a fake home in a temporary folder. Never calls
/// `uninstall()`: that also touches the real login item, Keychain and the
/// running app bundle.
final class UninstallServiceFileTests: XCTestCase {

    private var home: URL!
    private var service: UninstallService!

    override func setUpWithError() throws {
        home = FileManager.default.temporaryDirectory
            .appendingPathComponent("UninstallServiceFileTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        service = UninstallService(home: home)
    }

    override func tearDownWithError() throws {
        if let home { try? FileManager.default.removeItem(at: home) }
        home = nil
        service = nil
    }

    private func make(_ relativePath: String) throws {
        let url = home.appendingPathComponent(relativePath)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("x".utf8).write(to: url)
    }

    private func exists(_ relativePath: String) -> Bool {
        FileManager.default.fileExists(atPath: home.appendingPathComponent(relativePath).path)
    }

    func testEveryPathStaysInsideHome() {
        let homePath = home.standardizedFileURL.path + "/"
        for url in service.supportFilePaths {
            XCTAssertTrue(url.standardizedFileURL.path.hasPrefix(homePath), "\(url.path) is outside home")
        }
    }

    func testRemovesTokenomicsFilesAndLeavesEverythingElse() throws {
        let removed = [
            "Library/Caches/com.robstout.tokenomics/org.sparkle-project.Sparkle/x",
            "Library/Containers/com.robstout.tokenomics/Data/x",
            "Library/Containers/com.robstout.tokenomics.widgets/Data/x",
            "Library/Group Containers/group.com.robstout.tokenomics/mac-side.json",
            "Library/HTTPStorages/com.robstout.tokenomics/httpstorages.sqlite",
            "Library/Application Support/Tokenomics/Bridge/ext-side.json",
            "Library/Application Support/Tokenomics/CLI Workspace/.keep",
            "Library/Logs/Tokenomics/x.log",
            "Library/Preferences/com.robstout.tokenomics.plist",
            ".tokenomics-cli/bin/codex",
            ".tokenomics-cli/lib/node_modules/@google/gemini-cli/package.json",
        ]
        let kept = [
            // The AI tools' own history, settings and logins.
            ".claude/.credentials.json",
            ".claude/projects/x.jsonl",
            ".codex/auth.json",
            ".gemini/settings.json",
            ".local/bin/claude",
            "Library/Application Support/Cursor/User/globalStorage/state.vscdb",
            // Look-alikes that aren't ours.
            "Library/Caches/com.robstout.cortex/x",
            "Library/HTTPStorages/com.robstout.cortex.binarycookies",
            "Library/Preferences/com.robstout.cortex.plist",
        ]
        for path in removed + kept { try make(path) }

        service.removeSupportFiles()

        for path in removed {
            XCTAssertFalse(exists(path), "Should be removed: \(path)")
        }
        XCTAssertFalse(exists(".tokenomics-cli"))
        XCTAssertFalse(exists("Library/Application Support/Tokenomics"))
        for path in kept {
            XCTAssertTrue(exists(path), "Should be left alone: \(path)")
        }
    }

    func testMissingFilesAreFine() {
        service.removeSupportFiles()
        service.removeBrowserManifests()
        XCTAssertTrue(FileManager.default.fileExists(atPath: home.path))
    }

    // MARK: Browser manifests

    private let manifest = NMHManifestInstaller.manifestFileName

    func testKeepsInstalledBrowsersDataAndOtherAppsManifests() throws {
        let chromeData = "Library/Application Support/Google/Chrome/Default/Preferences"
        let otherManifest = "Library/Application Support/Microsoft Edge/NativeMessagingHosts/com.1password.1password.json"
        try make(chromeData)
        try make(otherManifest)
        try make("Library/Application Support/Google/Chrome/NativeMessagingHosts/\(manifest)")
        try make("Library/Application Support/Microsoft Edge/NativeMessagingHosts/\(manifest)")

        service.removeBrowserManifests()

        XCTAssertFalse(exists("Library/Application Support/Google/Chrome/NativeMessagingHosts/\(manifest)"))
        XCTAssertFalse(exists("Library/Application Support/Microsoft Edge/NativeMessagingHosts/\(manifest)"))
        XCTAssertTrue(exists(chromeData))
        XCTAssertTrue(exists(otherManifest))
    }
}

