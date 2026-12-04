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
}
