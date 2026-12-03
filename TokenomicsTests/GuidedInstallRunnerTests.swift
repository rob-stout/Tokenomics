import XCTest
@testable import Tokenomics

/// Guards the "no scary macOS prompts" fix: CLIs we start must run in an empty
/// folder (never `~` or `/`, where their startup scans hit Music, Photos and cloud
/// drives), and a long-lived CLI must stop when we cancel it.
final class GuidedInstallRunnerTests: XCTestCase {

    func testCommandsRunInTheEmptyCLIWorkspace() async throws {
        let runner = GuidedInstallRunner()
        let handle = try await runner.runCommand(executable: URL(fileURLWithPath: "/bin/pwd"), args: [])

        var output: [String] = []
        for await event in handle.events {
            if case .stdout(let line) = event { output.append(line) }
        }

        let expected = GuidedInstallRunner.cliWorkingDirectory.resolvingSymlinksInPath().path
        XCTAssertEqual(output.first, expected)
        XCTAssertNotEqual(output.first, NSHomeDirectory())
        XCTAssertNotEqual(output.first, "/")
    }

    /// Before the fix, `cancel()` waited behind `waitUntilExit()` until the process
    /// ended by itself, so an interactive CLI was never stopped.
    func testCancelStopsALongRunningProcess() async throws {
        let runner = GuidedInstallRunner()
        let handle = try await runner.runCommand(executable: URL(fileURLWithPath: "/bin/sleep"), args: ["30"])

        let started = Date()
        try await Task.sleep(for: .milliseconds(300))
        await runner.cancel()

        var exitCode: Int32?
        for await event in handle.events {
            if case .exited(let code) = event { exitCode = code }
        }

        XCTAssertNotNil(exitCode)
        XCTAssertNotEqual(exitCode, 0, "sleep should have been terminated, not finished")
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
    }
}
