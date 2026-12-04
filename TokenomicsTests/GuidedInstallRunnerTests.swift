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

    /// gemini asks "Do you want to continue? [Y/n]: " with no newline and waits for
    /// an answer. Before the fix that text never reached the connector, so it never
    /// answered and the browser never opened. Here a shell script plays gemini: it
    /// only prints "got y" if we saw the question and answered it.
    func testAYesNoQuestionWithoutANewlineArrivesAndCanBeAnswered() async throws {
        let runner = GuidedInstallRunner()
        let handle = try await runner.runCommand(
            executable: URL(fileURLWithPath: "/bin/sh"),
            args: ["-c", "printf 'Opening authentication page in your browser. Do you want to continue? [Y/n]: '; read answer; echo \"got $answer\""]
        )

        var lines: [String] = []
        let timeout = Task {
            try await Task.sleep(for: .seconds(5))
            await runner.cancel()
        }
        for await event in handle.events {
            guard case .stdout(let line) = event else { continue }
            lines.append(line)
            if line.contains("Do you want to continue?") { handle.writeStdin("y\n") }
        }
        timeout.cancel()

        XCTAssertEqual(lines.first, "Opening authentication page in your browser. Do you want to continue? [Y/n]:")
        XCTAssertEqual(lines.last, "got y")
    }
}

final class OutputLineSplitterTests: XCTestCase {

    private func split(_ text: String) -> [String] {
        var splitter = OutputLineSplitter()
        var out: [String] = []
        for byte in Array(text.utf8) {
            if let line = splitter.append(byte) { out.append(line) }
        }
        if let rest = splitter.finish() { out.append(rest) }
        return out
    }

    func testOrdinaryLines() {
        XCTAssertEqual(split("one\ntwo\r\nthree"), ["one", "two", "three"])
    }

    func testYesNoPromptIsDeliveredBeforeItsNewline() {
        var splitter = OutputLineSplitter()
        var delivered: String?
        for byte in Array("Do you want to continue? [Y/n]: ".utf8) {
            if let line = splitter.append(byte) { delivered = line }
        }
        XCTAssertEqual(delivered, "Do you want to continue? [Y/n]:")
    }

    /// gh's device-code line must stay whole: the code scanner reads it as one line.
    func testColonLinesThatAreNotQuestionsStayWhole() {
        XCTAssertEqual(
            split("! First copy your one-time code: ABCD-1234\nOpen this URL: https://github.com/login/device\n"),
            ["! First copy your one-time code: ABCD-1234", "Open this URL: https://github.com/login/device"]
        )
    }

    func testColoredPromptStillCounts() {
        XCTAssertTrue(OutputLineSplitter.looksLikePrompt("\u{1B}[1mContinue? [Y/n]\u{1B}[0m: "))
    }
}

final class ClaudeInstallGateTests: XCTestCase {

    /// A leftover sign-in on a Mac without Claude Code must lead to the install
    /// step, not to Terminal (where `claude` would be "command not found").
    func testLeftoverSignInWithoutTheProgramMeansInstallFirst() {
        XCTAssertEqual(ClaudeConnector.requiringBinary(.authExpired, binaryPresent: { false }), .notInstalled)
        XCTAssertEqual(ClaudeConnector.requiringBinary(.installedNoAuth, binaryPresent: { false }), .notInstalled)
    }

    func testWithTheProgramPresentNothingChanges() {
        XCTAssertEqual(ClaudeConnector.requiringBinary(.authExpired, binaryPresent: { true }), .authExpired)
        XCTAssertEqual(ClaudeConnector.requiringBinary(.installedNoAuth, binaryPresent: { true }), .installedNoAuth)
        XCTAssertEqual(ClaudeConnector.requiringBinary(.connected(plan: "Max"), binaryPresent: { false }), .connected(plan: "Max"))
    }
}
