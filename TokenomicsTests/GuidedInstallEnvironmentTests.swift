import XCTest
@testable import Tokenomics

/// The environment and PATH every CLI we start gets. Both bugs only showed up when
/// the app was opened from Finder, never from Xcode, so they're pinned here.
final class GuidedInstallEnvironmentTests: XCTestCase {

    private let finderPath = "/usr/bin:/bin:/usr/sbin:/sbin"

    // MARK: - CI

    /// gemini exits with "Manual authorization is required but the current session
    /// is non-interactive" when it sees CI=true, so sign-in CLIs must not get it.
    func testSignInCLIsDoNotGetCI() {
        let env = GuidedInstallRunner.environment(
            for: .interactive, executable: nil, extra: nil, inherited: ["PATH": finderPath])
        XCTAssertNil(env["CI"])
        XCTAssertEqual(env["TERM"], "dumb")
        XCTAssertEqual(env["HOME"], NSHomeDirectory())
    }

    func testInstallsKeepCI() {
        let env = GuidedInstallRunner.environment(
            for: .install, executable: nil, extra: nil, inherited: ["PATH": finderPath])
        XCTAssertEqual(env["CI"], "true")
    }

    func testCallerExtrasWin() {
        let env = GuidedInstallRunner.environment(
            for: .install, executable: nil,
            extra: ["npm_config_prefix": "/x", "TERM": "xterm"],
            inherited: [:])
        XCTAssertEqual(env["npm_config_prefix"], "/x")
        XCTAssertEqual(env["TERM"], "xterm")
    }

    /// End to end through `runCommand`: what the real subprocess sees.
    func testARunningSignInCommandSeesNoCI() async throws {
        let runner = GuidedInstallRunner()
        let handle = try await runner.runCommand(
            executable: URL(fileURLWithPath: "/bin/sh"),
            args: ["-c", "echo \"CI=${CI:-unset}\""])
        var lines: [String] = []
        for await event in handle.events {
            if case .stdout(let line) = event { lines.append(line) }
        }
        XCTAssertEqual(lines, ["CI=unset"])
    }

    // MARK: - PATH

    /// Opened from Finder the app's PATH is only the system folders, where there's
    /// no `node` for npm's `#!/usr/bin/env node` line.
    func testPathFromFinderStillFindsNodeAndBrew() {
        let path = GuidedInstallRunner.searchPath(
            executableDirectory: "/opt/homebrew/bin",
            toolDirectories: ["/opt/homebrew/bin", "/Users/me/.nvm/versions/node/v22.0.0/bin"],
            home: "/Users/me",
            inherited: finderPath
        )
        let parts = path.split(separator: ":").map(String.init)

        for required in ["/opt/homebrew/bin", "/usr/local/bin", "/Users/me/.local/bin",
                         "/Users/me/.nvm/versions/node/v22.0.0/bin",
                         "/usr/bin", "/bin", "/usr/sbin", "/sbin",
                         GuidedInstallRunner.npmBinDir.path] {
            XCTAssertTrue(parts.contains(required), "\(required) missing from \(path)")
        }
        XCTAssertEqual(parts.count, Set(parts).count, "PATH has duplicates: \(path)")
    }

    /// An nvm `npm` must run with the nvm `node` beside it, not a Homebrew one.
    func testTheProgramsOwnFolderComesBeforeOtherNodes() {
        let nvm = "/Users/me/.nvm/versions/node/v22.0.0/bin"
        let parts = GuidedInstallRunner.searchPath(
            executableDirectory: nvm,
            toolDirectories: ["/opt/homebrew/bin"],
            home: "/Users/me",
            inherited: nil
        ).split(separator: ":").map(String.init)

        XCTAssertEqual(parts.first, GuidedInstallRunner.npmBinDir.path)
        guard let nvmIndex = parts.firstIndex(of: nvm),
              let brewIndex = parts.firstIndex(of: "/opt/homebrew/bin") else {
            return XCTFail("expected both folders in \(parts)")
        }
        XCTAssertLessThan(nvmIndex, brewIndex)
    }

    func testInheritedEntriesAreKeptAfterTheKnownOnes() {
        let parts = GuidedInstallRunner.searchPath(
            executableDirectory: nil,
            toolDirectories: [],
            home: "/Users/me",
            inherited: "/custom/bin::/usr/bin"
        ).split(separator: ":").map(String.init)

        XCTAssertEqual(parts.last, "/custom/bin")
        XCTAssertFalse(parts.contains(""))
    }

    /// The real call: a `#!/usr/bin/env node` script run from a Finder-style PATH.
    /// Skipped on Macs without Node, where there is nothing for it to find.
    func testAnEnvNodeScriptRunsWithAFinderStylePath() async throws {
        try XCTSkipIf(SystemPrerequisiteDetector.nodePath() == nil, "Node isn't installed on this Mac")

        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("env-node-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let script = dir.appendingPathComponent("hello")
        try "#!/usr/bin/env node\nconsole.log('node ok')\n".write(to: script, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)

        let env = GuidedInstallRunner.environment(
            for: .interactive, executable: script, extra: nil, inherited: ["PATH": finderPath])
        let process = Process()
        process.executableURL = script
        process.environment = env
        let output = Pipe()
        process.standardOutput = output
        process.standardError = output
        try process.run()
        process.waitUntilExit()
        let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)

        XCTAssertEqual(process.terminationStatus, 0, text)
        XCTAssertEqual(text.trimmingCharacters(in: .whitespacesAndNewlines), "node ok")
    }
}

final class NodeVersionOrderTests: XCTestCase {

    /// nvm folders are listed in no particular order; the newest Node must win.
    func testNewestNvmVersionComesFirst() {
        let sorted = ["v9.11.2", "v18.20.4", "system", "v22.11.0", "v22.2.0"].sorted {
            SystemPrerequisiteDetector.isNewerVersion($0, than: $1)
        }
        XCTAssertEqual(sorted, ["v22.11.0", "v22.2.0", "v18.20.4", "v9.11.2", "system"])
    }

    func testEqualVersionsAreNotNewer() {
        XCTAssertFalse(SystemPrerequisiteDetector.isNewerVersion("v20.1.0", than: "v20.1.0"))
    }
}
