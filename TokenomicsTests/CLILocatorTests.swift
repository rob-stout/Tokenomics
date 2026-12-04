import XCTest
@testable import Tokenomics

/// Counts login-shell searches and answers them from a fixed map.
private final class ShellStub: @unchecked Sendable {
    private let lock = NSLock()
    private var _calls: [String] = []
    private let answers: [String: URL]

    init(answers: [String: URL] = [:]) { self.answers = answers }

    var calls: [String] { lock.withLock { _calls } }

    func find(_ name: String) -> URL? {
        lock.withLock { _calls.append(name) }
        return answers[name]
    }
}

final class CLILocatorTests: XCTestCase {
    private var home: URL!

    override func setUpWithError() throws {
        home = FileManager.default.temporaryDirectory
            .appendingPathComponent("CLILocatorTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: home)
    }

    /// An executable file standing in for a tool installed by a version manager.
    private func makeTool(_ name: String) throws -> URL {
        let bin = home.appendingPathComponent(".nvm/versions/node/v22/bin")
        try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
        let tool = bin.appendingPathComponent(name)
        try Data("#!/bin/sh\n".utf8).write(to: tool)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: tool.path)
        return tool
    }

    private func write(_ relativePath: String, _ contents: String = "{}") throws {
        let file = home.appendingPathComponent(relativePath)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(contents.utf8).write(to: file)
    }

    // MARK: CLILocator

    func testWithoutASignInOnDiskTheLoginShellIsNeverStarted() async {
        let shell = ShellStub()
        let locator = CLILocator(
            commandName: "gemini",
            evidenceFile: home.appendingPathComponent(".gemini/oauth_creds.json"),
            fixedPath: { nil },
            findInLoginShell: { shell.find($0) }
        )
        let found = await locator.locate()
        XCTAssertNil(found)
        XCTAssertEqual(shell.calls, [])
    }

    func testAMissIsNotRetriedRightAway() async throws {
        try write(".gemini/oauth_creds.json")
        let shell = ShellStub()
        let locator = CLILocator(
            commandName: "gemini",
            evidenceFile: home.appendingPathComponent(".gemini/oauth_creds.json"),
            fixedPath: { nil },
            findInLoginShell: { shell.find($0) }
        )
        _ = await locator.locate()
        _ = await locator.locate()
        XCTAssertEqual(shell.calls, ["gemini"])
    }

    /// Polls overlap; each used to start its own interactive login shell.
    func testOverlappingLookupsShareOneLoginShellSearch() async throws {
        try write(".gemini/oauth_creds.json")
        let gemini = try makeTool("gemini")
        let shell = ShellStub(answers: ["gemini": gemini])
        let locator = CLILocator(
            commandName: "gemini",
            evidenceFile: home.appendingPathComponent(".gemini/oauth_creds.json"),
            fixedPath: { nil },
            findInLoginShell: { name in
                // Slow, like a real login shell, so the lookups overlap.
                try? await Task.sleep(for: .milliseconds(200))
                return shell.find(name)
            }
        )
        async let first = locator.locate()
        async let second = locator.locate()
        async let third = locator.locate()
        let results = await [first, second, third]

        XCTAssertEqual(results, [gemini, gemini, gemini])
        XCTAssertEqual(shell.calls, ["gemini"])
    }

    // MARK: Providers find what the connectors find

    /// The reported gap: gemini under nvm is found by the connector's login-shell
    /// search, signs in, and the provider must then report connected.
    func testGeminiProviderFindsAnNvmInstallAfterSignIn() async throws {
        let gemini = try makeTool("gemini")
        try write(".gemini/oauth_creds.json", #"{"access_token":"x"}"#)
        let shell = ShellStub(answers: ["gemini": gemini])
        let provider = GeminiProvider(home: home, fixedCLIPath: { nil }, findInLoginShell: { shell.find($0) })

        let state = await provider.checkConnection()
        guard case .connected = state else {
            return XCTFail("expected connected, got \(state)")
        }
    }

    func testGeminiProviderWithoutASignInStaysNotInstalledAndSkipsTheShell() async {
        let shell = ShellStub()
        let provider = GeminiProvider(home: home, fixedCLIPath: { nil }, findInLoginShell: { shell.find($0) })

        let state = await provider.checkConnection()
        XCTAssertEqual(state, .notInstalled)
        XCTAssertEqual(shell.calls, [])
    }

    func testCopilotProviderFindsGhThroughTheLoginShell() async throws {
        let gh = try makeTool("gh")
        try write(".config/gh/hosts.yml", "github.com:\n  user: someone\n")
        let shell = ShellStub(answers: ["gh": gh])
        let provider = CopilotProvider(home: home, fixedGhPath: { nil }, findInLoginShell: { shell.find($0) })

        let found = await provider.ghExecutable()
        XCTAssertEqual(found, gh)
    }

    func testCopilotProviderPrefersTheFixedLocation() async {
        let fixed = URL(fileURLWithPath: "/opt/homebrew/bin/gh")
        let shell = ShellStub()
        let provider = CopilotProvider(home: home, fixedGhPath: { fixed }, findInLoginShell: { shell.find($0) })

        let found = await provider.ghExecutable()
        XCTAssertEqual(found, fixed)
        XCTAssertEqual(shell.calls, [])
    }
}
