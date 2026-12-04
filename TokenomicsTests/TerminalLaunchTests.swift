import XCTest
@testable import Tokenomics

/// `openInTerminal` without opening Terminal: the launch step is replaced by a
/// counter that takes a while, like the Automation prompt does.
final class TerminalLaunchTests: XCTestCase {

    private actor LaunchCounter {
        private(set) var commands: [String] = []
        func record(_ command: String) { commands.append(command) }
    }

    private func slowLaunch(_ counter: LaunchCounter) -> @Sendable (String) async -> GuidedInstallRunner.TerminalLaunchResult {
        { command in
            await counter.record(command)
            try? await Task.sleep(for: .milliseconds(300))
            return .opened
        }
    }

    /// Before: every tap during the permission prompt became its own Terminal window.
    func testRepeatedTapsWhileALaunchIsPendingShareIt() async {
        let counter = LaunchCounter()
        let launch = slowLaunch(counter)
        let command = "echo shared-\(UUID().uuidString)"

        async let first = GuidedInstallRunner.openInTerminal(command, launch: launch)
        async let second = GuidedInstallRunner.openInTerminal(command, launch: launch)
        async let third = GuidedInstallRunner.openInTerminal(command, launch: launch)
        let results = await [first, second, third]

        let launched = await counter.commands
        XCTAssertEqual(launched, [command])
        for result in results {
            guard case .opened = result else { return XCTFail("expected .opened, got \(result)") }
        }
    }

    /// The guard only covers a launch in flight; trying again afterwards opens again.
    func testALaterTapLaunchesAgain() async {
        let counter = LaunchCounter()
        let launch = slowLaunch(counter)
        let command = "echo again-\(UUID().uuidString)"

        _ = await GuidedInstallRunner.openInTerminal(command, launch: launch)
        _ = await GuidedInstallRunner.openInTerminal(command, launch: launch)

        let launched = await counter.commands
        XCTAssertEqual(launched, [command, command])
    }

    func testDifferentCommandsDontWaitOnEachOther() async {
        let counter = LaunchCounter()
        let launch = slowLaunch(counter)
        let id = UUID().uuidString

        async let first = GuidedInstallRunner.openInTerminal("echo a-\(id)", launch: launch)
        async let second = GuidedInstallRunner.openInTerminal("echo b-\(id)", launch: launch)
        _ = await (first, second)

        let launched = await counter.commands
        XCTAssertEqual(Set(launched), ["echo a-\(id)", "echo b-\(id)"])
    }

    func testDeniedPermissionReachesEveryWaitingCaller() async {
        let command = "echo denied-\(UUID().uuidString)"
        let launch: @Sendable (String) async -> GuidedInstallRunner.TerminalLaunchResult = { _ in
            try? await Task.sleep(for: .milliseconds(200))
            return .automationDenied
        }
        async let first = GuidedInstallRunner.openInTerminal(command, launch: launch)
        async let second = GuidedInstallRunner.openInTerminal(command, launch: launch)
        for result in await [first, second] {
            guard case .automationDenied = result else { return XCTFail("expected .automationDenied, got \(result)") }
        }
    }

    // MARK: - Script

    func testScriptRunsInTheWorkspaceAndEscapesQuotes() {
        let script = GuidedInstallRunner.terminalScript(
            for: #"'/Users/me/.local/bin/claude' auth login && echo "ok""#,
            workingDirectory: "/Users/me/Library/Application Support/Tokenomics/CLI Workspace")

        XCTAssertTrue(script.contains(
            #"set theCommand to "cd '/Users/me/Library/Application Support/Tokenomics/CLI Workspace' && '/Users/me/.local/bin/claude' auth login && echo \"ok\"""#),
            script)
    }

    /// When Tokenomics is the one launching Terminal, the command goes into the
    /// startup window instead of a second one; an open Terminal gets a new window.
    func testScriptUsesTheStartupWindowOnlyWhenItLaunchesTerminal() {
        let script = GuidedInstallRunner.terminalScript(for: "echo hi", workingDirectory: "/tmp")
        XCTAssertTrue(script.contains(#"set wasRunning to application "Terminal" is running"#))
        XCTAssertTrue(script.contains("do script theCommand in window 1"))
        guard let runningBranch = script.range(of: "if wasRunning then"),
              let elseBranch = script.range(of: "else", range: runningBranch.upperBound..<script.endIndex) else {
            return XCTFail(script)
        }
        let whenRunning = script[runningBranch.upperBound..<elseBranch.lowerBound]
        XCTAssertFalse(whenRunning.contains("window 1"), "must not type into the user's own window")
    }
}
