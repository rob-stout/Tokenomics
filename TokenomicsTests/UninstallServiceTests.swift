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

    // MARK: - Refusing to run under tests

    // `uninstall()` returns before its first step when `isRunningUnderTests` is
    // true. These prove that check is true here; they deliberately don't call
    // `uninstall()`, since a broken check would then wipe this Mac's install.

    func testThisTestProcessIsDetected() {
        XCTAssertTrue(UninstallService.isRunningUnderTests)
    }

    func testEitherSignalCountsAsATestProcess() {
        let hosted = ["XCTestConfigurationFilePath": "/tmp/x.xctestconfiguration"]
        XCTAssertTrue(RuntimeEnvironment.isTestProcess(environment: hosted, xcTestLoaded: false))
        XCTAssertTrue(RuntimeEnvironment.isTestProcess(environment: [:], xcTestLoaded: true))
        XCTAssertFalse(RuntimeEnvironment.isTestProcess(environment: ["HOME": "/Users/x"], xcTestLoaded: false))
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
        service = UninstallService(home: home, preferencesDomains: [])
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

    func testLiveServiceErasesTheAppsOwnPreferencesDomain() {
        // The test host is the app, so this is the real bundle id.
        XCTAssertEqual(UninstallService.live.preferencesDomains, [Bundle.main.bundleIdentifier ?? ""])
    }

    func testRemovesTokenomicsFilesAndLeavesEverythingElse() throws {
        let removed = [
            "Library/Caches/com.robstout.tokenomics/org.sparkle-project.Sparkle/x",
            "Library/Containers/com.robstout.tokenomics/Data/x",
            "Library/Group Containers/group.com.robstout.tokenomics/mac-side.json",
            "Library/HTTPStorages/com.robstout.tokenomics/httpstorages.sqlite",
            "Library/HTTPStorages/com.robstout.tokenomics.binarycookies",
            "Library/Application Support/Tokenomics/Bridge/ext-side.json",
            "Library/Application Support/Tokenomics/CLI Workspace/.keep",
            "Library/Logs/Tokenomics/x.log",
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
            // macOS protects this one; trying to remove it fails or prompts.
            "Library/Containers/com.robstout.tokenomics.widgets/Data/x",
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

    // MARK: Child processes

    func testWaitsForAStoppedProcessToExit() throws {
        let sleeper = Process()
        sleeper.executableURL = URL(fileURLWithPath: "/bin/sleep")
        sleeper.arguments = ["30"]
        try sleeper.run()
        let pid = sleeper.processIdentifier
        XCTAssertFalse(UninstallService.waitForExit([pid], timeout: 0.2), "Still running before it's stopped")
        XCTAssertEqual(kill(pid, SIGTERM), 0)
        XCTAssertTrue(UninstallService.waitForExit([pid], timeout: 3))
        XCTAssertFalse(sleeper.isRunning)
    }

    func testWaitingForNothingReturnsAtOnce() {
        XCTAssertTrue(UninstallService.waitForExit([], timeout: 0))
    }

    func testMissingFilesAreFine() {
        service.removeSupportFiles()
        service.removeBrowserManifests()
        XCTAssertTrue(FileManager.default.fileExists(atPath: home.path))
    }

    // MARK: Browser manifests

    private let manifest = NMHManifestInstaller.manifestFileName

    func testRemovesManifestsAndTheEmptyFoldersMadeForThem() throws {
        // Browsers that aren't installed: installAll() made these folders.
        try make("Library/Application Support/Vivaldi/NativeMessagingHosts/\(manifest)")
        try make("Library/Application Support/Google/Chrome Canary/NativeMessagingHosts/\(manifest)")
        try make("Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts/\(manifest)")

        service.removeBrowserManifests()

        XCTAssertFalse(exists("Library/Application Support/Vivaldi"))
        XCTAssertFalse(exists("Library/Application Support/Google"))
        XCTAssertFalse(exists("Library/Application Support/BraveSoftware"))
        XCTAssertTrue(exists("Library/Application Support"), "Never removes Application Support itself")
    }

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

    /// Installs a manifest at every path the installer can write (every channel's
    /// browser "installed"), then uninstalls: none may be left. Fails if a path is
    /// added to the installer without the uninstaller removing it (R5).
    func testRemovesEveryManifestTheInstallerCanWrite() throws {
        let appSupport = home.appendingPathComponent("Library/Application Support", isDirectory: true)
        let all = NMHManifestInstaller.allManifestURLs(appSupportURL: appSupport)
        for (_, url) in all {
            // The channel's user-data folder, so the installer treats the browser as installed.
            try FileManager.default.createDirectory(
                at: url.deletingLastPathComponent().deletingLastPathComponent(), withIntermediateDirectories: true)
        }
        let installed = NMHManifestInstaller.install(appSupportURL: appSupport, bridgePath: "/x/TokenomicsBridge")
        XCTAssertEqual(installed.written, all.count)
        XCTAssertEqual(installed.written + installed.skipped + installed.unchanged + installed.failed,
                       all.count, "the installer writes nothing outside allManifestURLs")

        service.removeBrowserManifests()

        let leftovers = (FileManager.default.enumerator(at: home, includingPropertiesForKeys: nil)?
            .compactMap { $0 as? URL } ?? [])
            .filter { $0.lastPathComponent == manifest }
        XCTAssertEqual(leftovers.map(\.path), [])
    }

    /// `brew uninstall --zap` must remove the same manifests as the in-app uninstaller.
    /// The tap repo's copy of the cask is synced from this one at release (R5).
    func testCaskZapListsEveryManifest() throws {
        let cask = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Casks/tokenomics.rb")
        let text = try String(contentsOf: cask, encoding: .utf8)
        let appSupport = URL(fileURLWithPath: "/APPSUPPORT")
        for (browser, url) in NMHManifestInstaller.allManifestURLs(appSupportURL: appSupport) {
            let zapPath = url.path.replacingOccurrences(of: "/APPSUPPORT", with: "~/Library/Application Support")
            XCTAssertTrue(text.contains("\"\(zapPath)\""), "zap is missing \(browser): \(zapPath)")
        }
    }
}

// MARK: - Preferences

/// Uses a throwaway defaults domain, never the app's own.
final class UninstallServicePreferencesTests: XCTestCase {

    private var domain: String!

    override func setUp() {
        domain = "UninstallServicePreferencesTests-\(UUID().uuidString)"
    }

    override func tearDown() {
        if let domain {
            // Erasing makes cfprefsd write an empty plist a moment later; wait for
            // it so the throwaway file doesn't outlive the test.
            if UserDefaults.standard.persistentDomain(forName: domain)?.isEmpty == false {
                // Delete first so the empty file's arrival is visible.
                try? FileManager.default.removeItem(at: plistURL(domain))
                UserDefaults.standard.removePersistentDomain(forName: domain)
                waitForFile(plistURL(domain), toExist: true)
            }
            try? FileManager.default.removeItem(at: plistURL(domain))
        }
        domain = nil
    }

    private func plistURL(_ domain: String) -> URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Preferences/\(domain).plist")
    }

    /// Asks `cfprefsd` (via the `defaults` tool) rather than looking at the
    /// file, since `cfprefsd` is what serves the settings back to the app.
    private func defaultsRead(_ domain: String) throws -> (status: Int32, output: String) {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/defaults")
        process.arguments = ["read", domain]
        let out = Pipe()
        process.standardOutput = out
        process.standardError = Pipe()
        try process.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, String(decoding: data, as: UTF8.self))
    }

    /// Waits for cfprefsd's asynchronous write of the emptied domain.
    private func waitForFile(_ url: URL, toExist: Bool) {
        let deadline = Date().addingTimeInterval(3)
        while FileManager.default.fileExists(atPath: url.path) != toExist, Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
        }
    }

    func testSettingsAreReallyGone() throws {
        let suite = try XCTUnwrap(UserDefaults(suiteName: domain))
        suite.set(true, forKey: "hasCompletedOnboarding")
        suite.synchronize()
        let before = try defaultsRead(domain)
        XCTAssertEqual(before.status, 0)
        XCTAssertTrue(before.output.contains("hasCompletedOnboarding"))

        // The real home, because that's where cfprefsd keeps every domain. Only
        // removePreferences() runs, and only for the throwaway domain.
        let service = UninstallService(
            home: FileManager.default.homeDirectoryForCurrentUser,
            preferencesDomains: [domain]
        )

        // Pass 1, during the uninstall: the values go.
        service.removePreferences()
        let after = try defaultsRead(domain)
        XCTAssertFalse(after.output.contains("hasCompletedOnboarding"), "defaults still has: \(after.output)")
        XCTAssertNil(suite.object(forKey: "hasCompletedOnboarding"))

        // Pass 2, the sweep at quit: the empty file cfprefsd wrote goes too, for good.
        let plist = plistURL(domain)
        waitForFile(plist, toExist: true)
        service.removePreferences()
        XCTAssertFalse(FileManager.default.fileExists(atPath: plist.path), "Empty plist left behind")
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        XCTAssertFalse(FileManager.default.fileExists(atPath: plist.path), "cfprefsd wrote the file back")
        XCTAssertFalse(try defaultsRead(domain).output.contains("hasCompletedOnboarding"))
    }

    /// The file watcher that outlives the app, on files in a temporary folder.
    func testWatcherDeletesOnlyEmptyPreferencesFiles() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("UninstallWatcher-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        func plist(_ name: String, _ values: [String: Any]) throws -> URL {
            let url = dir.appendingPathComponent(name)
            try PropertyListSerialization.data(fromPropertyList: values, format: .binary, options: 0).write(to: url)
            return url
        }
        let empty = try plist("empty.plist", [:])
        let withSettings = try plist("settings.plist", ["textSize": "compact"])
        // Written while the watcher is already running, like cfprefsd's late write.
        let late = dir.appendingPathComponent("late.plist")
        // A path with spaces and shell characters stays a plain argument.
        let odd = try plist("a b $(touch pwned) ;.plist", [:])

        let watcher = try UninstallService.startEmptyPreferencesFileWatcher(
            files: [empty, withSettings, late, odd], polls: 12
        )
        Thread.sleep(forTimeInterval: 0.6)
        _ = try plist("late.plist", [:])
        watcher.waitUntilExit()

        let fm = FileManager.default
        XCTAssertFalse(fm.fileExists(atPath: empty.path))
        XCTAssertFalse(fm.fileExists(atPath: late.path), "Missed the file written after it started")
        XCTAssertFalse(fm.fileExists(atPath: odd.path))
        XCTAssertTrue(fm.fileExists(atPath: withSettings.path), "Deleted a file that still has settings")
        XCTAssertFalse(fm.fileExists(atPath: dir.appendingPathComponent("pwned").path))
    }

    func testNeverDeletesAPreferencesFileThatStillHasSettings() throws {
        let suite = try XCTUnwrap(UserDefaults(suiteName: domain))
        suite.set("compact", forKey: "textSize")
        suite.synchronize()
        // A domain that isn't being erased.
        UninstallService(home: FileManager.default.homeDirectoryForCurrentUser, preferencesDomains: [])
            .removePreferences()
        XCTAssertTrue(try defaultsRead(domain).output.contains("textSize"))
    }
}

// MARK: - Window lifecycle

/// Drives `UninstallViewModel` with a fake run and quit: nothing is removed.
@MainActor
final class UninstallViewModelTests: XCTestCase {

    /// A run that waits until the test lets it finish.
    @MainActor
    final class FakeRun {
        private var continuation: CheckedContinuation<Bool, Never>?
        private var progress: (@Sendable (UninstallService.Step) -> Void)?
        private(set) var calls = 0

        func run(progress: @escaping @Sendable (UninstallService.Step) -> Void) async -> Bool {
            calls += 1
            self.progress = progress
            return await withCheckedContinuation { continuation = $0 }
        }

        func complete(_ steps: UninstallService.Step...) {
            steps.forEach { progress?($0) }
        }

        func finish(trashed: Bool) {
            continuation?.resume(returning: trashed)
            continuation = nil
        }
    }

    /// No pauses at all, for the lifecycle tests that don't look at the pacing.
    static var noPacing: UninstallViewModel.Pacing {
        UninstallViewModel.Pacing(interval: .zero, now: { .now }, sleep: { _ in })
    }

    private var fake: FakeRun!
    private var quits = 0
    private var windowShows = 0
    private var terminateReplies = 0
    private var model: UninstallViewModel!

    override func setUp() async throws {
        quits = 0
        windowShows = 0
        terminateReplies = 0
        let fake = FakeRun()
        self.fake = fake
        model = UninstallViewModel(
            run: { await fake.run(progress: $0) },
            quit: { [weak self] in self?.quits += 1 },
            showWindow: { [weak self] in self?.windowShows += 1 },
            pacing: Self.noPacing
        )
    }

    private func requestQuit() -> Bool {
        model.shouldTerminateNow { [weak self] in self?.terminateReplies += 1 }
    }

    /// Lets the model's Task run up to its next suspension point.
    private func settle() async {
        for _ in 0..<10 { await Task.yield() }
    }

    func testClosingBeforeUninstallIsJustACancel() {
        model.windowClosed()
        XCTAssertEqual(model.phase, .confirming)
        XCTAssertEqual(quits, 0)
    }

    func testDoneQuits() async {
        model.uninstall()
        await settle()
        fake.finish(trashed: true)
        await settle()
        XCTAssertEqual(model.phase, .done(appTrashed: true))
        XCTAssertEqual(quits, 0)
        model.done()
        XCTAssertEqual(quits, 1)
    }

    func testClosingTheDoneWindowQuits() async {
        model.uninstall()
        await settle()
        fake.finish(trashed: false)
        await settle()
        model.windowClosed()
        XCTAssertEqual(quits, 1)
    }

    func testClosingWhileWorkingQuitsWhenTheRunFinishes() async {
        model.uninstall()
        await settle()
        XCTAssertEqual(model.phase, .working(checked: 0))
        model.windowClosed()
        XCTAssertEqual(quits, 0, "Quitting mid-run would leave a half-removed install")
        fake.finish(trashed: true)
        await settle()
        XCTAssertEqual(quits, 1)
    }

    func testClosingWhileWorkingShowsTheWindowAgainIfTheAppIsntInTheTrash() async {
        model.uninstall()
        await settle()
        model.windowClosed()
        fake.finish(trashed: false)
        await settle()
        XCTAssertEqual(quits, 0, "Quitting would hide 'drag the app to the Trash'")
        XCTAssertEqual(windowShows, 1)
        XCTAssertEqual(model.phase, .done(appTrashed: false))
        model.windowAppeared()
        model.windowClosed()
        XCTAssertEqual(quits, 1, "Closing the done screen quits")
    }

    func testReopeningTheWindowMidRunReachesTheDoneScreen() async {
        model.uninstall()
        await settle()
        model.windowClosed()
        model.windowAppeared()
        fake.finish(trashed: true)
        await settle()
        XCTAssertEqual(quits, 0)
        XCTAssertEqual(windowShows, 0)
        XCTAssertEqual(model.phase, .done(appTrashed: true))
    }

    // MARK: Quit requests

    func testQuitBeforeOrAfterTheRunIsImmediate() async {
        XCTAssertTrue(requestQuit())
        model.uninstall()
        await settle()
        fake.finish(trashed: true)
        await settle()
        XCTAssertTrue(requestQuit())
        XCTAssertEqual(terminateReplies, 0)
    }

    func testQuitWhileWorkingWaitsForTheRun() async {
        model.uninstall()
        await settle()
        XCTAssertFalse(requestQuit(), "Quitting now would cut the cleanup off partway")
        XCTAssertEqual(terminateReplies, 0)
        fake.finish(trashed: true)
        await settle()
        XCTAssertEqual(terminateReplies, 1)
        XCTAssertEqual(quits, 0, "The held quit goes ahead; no second quit")
    }

    func testTheTimeLimitRepliesOnceEvenIfTheRunFinishesLater() async {
        model.uninstall()
        await settle()
        XCTAssertFalse(requestQuit())
        model.releasePendingTermination()
        XCTAssertEqual(terminateReplies, 1)
        fake.finish(trashed: true)
        await settle()
        model.releasePendingTermination()
        XCTAssertEqual(terminateReplies, 1)
    }

    func testASecondUninstallClickDoesNothing() async {
        model.uninstall()
        model.uninstall()
        await settle()
        XCTAssertEqual(fake.calls, 1)
        fake.finish(trashed: true)
        await settle()
    }

    // MARK: Writers stop first (R6)

    /// The app's writers stop before the removal starts, once, so nothing can
    /// recreate the files the run deletes.
    func testWritersStopOnceBeforeTheRunStarts() async {
        var events: [String] = []
        let fake = self.fake!
        model.stopWriters = { events.append("stop:runCalls=\(fake.calls)") }
        model.uninstall()
        model.uninstall()
        await settleWithWriterStop()
        XCTAssertEqual(events, ["stop:runCalls=0"])
        XCTAssertEqual(fake.calls, 1)
        fake.finish(trashed: true)
        await settleWithWriterStop()
        XCTAssertEqual(events.count, 1)
    }

    /// The writer stop adds suspension points before the run, so give the model's
    /// tasks more turns than `settle` does.
    private func settleWithWriterStop() async {
        for _ in 0..<5 { await settle() }
    }

    /// Stopping the writers must not get in the way of the lifecycle rules:
    /// a quit during the run is still held until it finishes.
    func testHeldQuitStillWaitsWithWritersStopped() async {
        var stopped = false
        model.stopWriters = { stopped = true }
        model.uninstall()
        await settleWithWriterStop()
        XCTAssertTrue(stopped)
        XCTAssertFalse(requestQuit())
        fake.finish(trashed: true)
        await settleWithWriterStop()
        XCTAssertEqual(terminateReplies, 1)
    }

    func testClosingBeforeUninstallDoesNotStopWriters() {
        var stopped = false
        model.stopWriters = { stopped = true }
        model.windowClosed()
        XCTAssertFalse(stopped, "a cancel leaves the app running normally")
    }
}

// MARK: - Check-off pacing

/// Drives the row check-off with a fake clock: no real waiting, and every
/// moment a check appears is chosen by the test.
@MainActor
final class UninstallCheckOffTests: XCTestCase {

    /// Time only moves when the test advances it.
    @MainActor
    private final class FakeClock {
        private let start = ContinuousClock.now
        private var elapsed: Duration = .zero
        private var sleepers: [(deadline: Duration, continuation: CheckedContinuation<Void, Never>)] = []

        var now: ContinuousClock.Instant { start + elapsed }

        func sleep(until deadline: ContinuousClock.Instant) async {
            guard deadline > now else { return }
            await withCheckedContinuation { sleepers.append((deadline - start, $0)) }
        }

        func advance(by duration: Duration) {
            elapsed += duration
            let due = sleepers.filter { $0.deadline <= elapsed }
            sleepers.removeAll { $0.deadline <= elapsed }
            due.forEach { $0.continuation.resume() }
        }

        /// Lets every sleeper go, so none is left suspended after a test.
        func releaseAll() {
            let all = sleepers
            sleepers = []
            all.forEach { $0.continuation.resume() }
        }
    }

    private typealias FakeRun = UninstallViewModelTests.FakeRun

    private var fake: FakeRun!
    private var clock: FakeClock!
    private var quits = 0
    private var terminateReplies = 0
    private var model: UninstallViewModel!

    override func setUp() async throws {
        quits = 0
        terminateReplies = 0
        let fake = FakeRun()
        let clock = FakeClock()
        self.fake = fake
        self.clock = clock
        model = UninstallViewModel(
            run: { await fake.run(progress: $0) },
            quit: { [weak self] in self?.quits += 1 },
            showWindow: {},
            pacing: UninstallViewModel.Pacing(
                interval: .milliseconds(800),
                now: { clock.now },
                sleep: { await clock.sleep(until: $0) }
            )
        )
    }

    override func tearDown() async throws {
        fake.finish(trashed: true)
        clock.releaseAll()
        await settle()
    }

    private func settle() async {
        for _ in 0..<20 { await Task.yield() }
    }

    private func advance(_ milliseconds: Int) async {
        clock.advance(by: .milliseconds(milliseconds))
        await settle()
    }

    private func requestQuit() -> Bool {
        model.shouldTerminateNow { [weak self] in self?.terminateReplies += 1 }
    }

    func testRowsCheckTopToBottomAtAHumanPace() async {
        model.uninstall()
        await settle()
        fake.complete(.browserConnection, .apiKeys, .appAndSettings)
        await settle()
        XCTAssertEqual(model.phase, .working(checked: 0), "Even instant work waits for the first beat")
        await advance(799)
        XCTAssertEqual(model.phase, .working(checked: 0))
        await advance(1)
        XCTAssertEqual(model.phase, .working(checked: 1))
        await advance(800)
        XCTAssertEqual(model.phase, .working(checked: 2))
        await advance(800)
        XCTAssertEqual(model.phase, .working(checked: 3))
        fake.finish(trashed: true)
        await settle()
        XCTAssertEqual(model.phase, .working(checked: 3), "The last check holds before the done screen")
        await advance(800)
        XCTAssertEqual(model.phase, .done(appTrashed: true))
    }

    func testASlowStepHoldsItsCheckUntilItsWorkIsDone() async {
        model.uninstall()
        await settle()
        fake.complete(.browserConnection, .apiKeys)
        await settle()
        await advance(5_000)
        XCTAssertEqual(model.phase, .working(checked: 0), "Row 1's work hasn't finished")
        fake.complete(.appAndSettings)
        await settle()
        XCTAssertEqual(model.phase, .working(checked: 1), "Already past the beat, so it checks at once")
        await advance(799)
        XCTAssertEqual(model.phase, .working(checked: 1), "The next beat counts from this check")
        await advance(1)
        XCTAssertEqual(model.phase, .working(checked: 2))
    }

    func testACheckNeverRunsAheadOfTheWorkAboveIt() async {
        model.uninstall()
        await settle()
        fake.complete(.appAndSettings, .apiKeys)
        await settle()
        await advance(800)
        XCTAssertEqual(model.phase, .working(checked: 1))
        await advance(10_000)
        XCTAssertEqual(model.phase, .working(checked: 1), "Row 3 is done but row 2 isn't")
        fake.complete(.browserConnection)
        await settle()
        XCTAssertEqual(model.phase, .working(checked: 2))
        await advance(800)
        XCTAssertEqual(model.phase, .working(checked: 3))
    }

    func testTheDoneScreenWaitsForTheRunEvenAfterTheLastCheck() async {
        model.uninstall()
        await settle()
        fake.complete(.browserConnection, .apiKeys, .appAndSettings)
        await settle()
        await advance(800)
        await advance(800)
        await advance(800)
        await advance(5_000)
        XCTAssertEqual(model.phase, .working(checked: 3), "Moving the app to the Trash is still running")
        fake.finish(trashed: false)
        await settle()
        XCTAssertEqual(model.phase, .done(appTrashed: false), "The hold has long passed")
    }

    func testClosingTheWindowSkipsThePacing() async {
        model.uninstall()
        await settle()
        model.windowClosed()
        fake.complete(.browserConnection, .apiKeys, .appAndSettings)
        fake.finish(trashed: true)
        await settle()
        XCTAssertEqual(quits, 1, "Quits as soon as the work is done, with no time passing")
    }

    func testClosingTheWindowMidPauseEndsThePause() async {
        model.uninstall()
        await settle()
        fake.complete(.browserConnection, .apiKeys, .appAndSettings)
        await settle()
        await advance(800)
        XCTAssertEqual(model.phase, .working(checked: 1))
        model.windowClosed()
        await settle()
        XCTAssertEqual(model.phase, .working(checked: 3))
        fake.finish(trashed: true)
        await settle()
        XCTAssertEqual(quits, 1)
    }

    func testClosingTheWindowStillWaitsForTheWork() async {
        model.uninstall()
        await settle()
        model.windowClosed()
        fake.complete(.apiKeys)
        await settle()
        XCTAssertEqual(model.phase, .working(checked: 0))
        XCTAssertEqual(quits, 0)
        fake.complete(.appAndSettings, .browserConnection)
        fake.finish(trashed: true)
        await settle()
        XCTAssertEqual(quits, 1)
    }

    func testAHeldQuitSkipsThePacing() async {
        model.uninstall()
        await settle()
        fake.complete(.browserConnection, .apiKeys, .appAndSettings)
        await settle()
        XCTAssertFalse(requestQuit())
        await settle()
        XCTAssertEqual(model.phase, .working(checked: 3))
        XCTAssertEqual(terminateReplies, 0, "The run itself hasn't finished")
        fake.finish(trashed: true)
        await settle()
        XCTAssertEqual(terminateReplies, 1)
        XCTAssertEqual(model.phase, .done(appTrashed: true))
    }

    func testReopeningTheWindowBringsThePacingBack() async {
        model.uninstall()
        await settle()
        model.windowClosed()
        model.windowAppeared()
        fake.complete(.browserConnection, .apiKeys, .appAndSettings)
        await settle()
        XCTAssertEqual(model.phase, .working(checked: 0))
        await advance(800)
        XCTAssertEqual(model.phase, .working(checked: 1))
    }

    func testARunThatReportsNothingStillChecksEveryRow() async {
        model.uninstall()
        await settle()
        fake.finish(trashed: false)
        await settle()
        for checked in 1...3 {
            await advance(800)
            XCTAssertEqual(model.phase, .working(checked: checked))
        }
        await advance(800)
        XCTAssertEqual(model.phase, .done(appTrashed: false))
    }
}
