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
    /// A device code is only useful while the CLI is waiting for it to be used, so
    /// lines must arrive as they're written, repeatedly, not once at exit.
    func testOutputArrivesWhileTheCommandIsStillRunning() async throws {
        for _ in 0..<10 {
            let runner = GuidedInstallRunner()
            let handle = try await runner.runCommand(
                executable: URL(fileURLWithPath: "/bin/sh"), args: ["-c", "echo code; sleep 30"])
            let started = Date()
            for await event in handle.events {
                if case .stdout("code") = event {
                    XCTAssertLessThan(Date().timeIntervalSince(started), 2)
                    await runner.cancel()
                }
            }
            XCTAssertLessThan(Date().timeIntervalSince(started), 5)
        }
    }
    /// Answering a CLI that already exited used to kill the app with SIGPIPE
    /// (the test host crashed with "signal pipe" before the fix).
    func testAnsweringACommandThatAlreadyExitedDoesNotCrash() async throws {
        let runner = GuidedInstallRunner()
        let handle = try await runner.runCommand(executable: URL(fileURLWithPath: "/usr/bin/true"), args: [])
        for await _ in handle.events {}

        for _ in 0..<3 { handle.writeStdin("y\n") }
    }
    /// A sign-in CLI must not outlive Tokenomics: quitting mid-sign-in used to
    /// leave gemini (and the node child it starts) running, orphaned.
    ///
    /// Only this test's own command is signalled, so commands other tests run at
    /// the same time are left alone. It still has to be in the quit registry to be
    /// reached at all.
    func testQuittingStopsARunningSignInCommandAndItsChildren() async throws {
        let runner = GuidedInstallRunner()
        let handle = try await runner.runCommand(
            executable: URL(fileURLWithPath: "/bin/sh"),
            args: ["-c", "sleep 31 & echo child $! $$; wait"])

        let started = Date()
        var childPID: pid_t?
        for await event in handle.events {
            if case .stdout(let line) = event, line.hasPrefix("child ") {
                let pids = line.split(separator: " ").dropFirst().compactMap { pid_t($0) }
                guard pids.count == 2 else { continue }
                childPID = pids[0]
                let shellPID = pids[1]
                GuidedInstallRunner.stopTrackedProcessesForQuit(where: { $0 == shellPID })
            }
        }
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
        let child = try XCTUnwrap(childPID)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertNotEqual(kill(child, 0), 0, "the CLI's child is still running")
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

    func testCRLFIsOneLineEnd() {
        XCTAssertEqual(split("one\r\ntwo\r\n\r\nthree\r\n"), ["one", "two", "three"])
    }

    /// A progress bar redraws one line with `\r`; only what's left on screen counts.
    func testRedrawnProgressLineIsDeliveredOnce() {
        let bar = (0...100).map { "\r[\($0)%]" }.joined()
        XCTAssertEqual(split("Downloading\n\(bar)\nDone\n"), ["Downloading", "[100%]", "Done"])
    }

    func testRedrawsWithoutAFinalNewlineDeliverTheLastStateAtTheEnd() {
        XCTAssertEqual(split("spin |\rspin /\rspin -\r"), ["spin -"])
    }

    /// A prompt drawn after a spinner still arrives at once.
    func testPromptAfterARedrawStillArrives() {
        var splitter = OutputLineSplitter()
        var delivered: [String] = []
        for byte in Array("Loading...\rContinue? [Y/n]: ".utf8) {
            if let line = splitter.append(byte) { delivered.append(line) }
        }
        XCTAssertEqual(delivered, ["Continue? [Y/n]:"])
    }

    /// Splits happen only on ASCII bytes, which never occur inside a multi-byte
    /// character, so text around a prompt comes through intact.
    func testMultiByteTextAroundAPromptStaysIntact() {
        XCTAssertEqual(
            split("Öffne den Browser 🌐 — weiter? [Y/n]: ✅ ok\n"),
            ["Öffne den Browser 🌐 — weiter? [Y/n]:", "✅ ok"])
    }

    /// One stray non-UTF-8 byte used to make the whole line undecodable, and it vanished.
    func testInvalidUTF8DoesNotDropTheLine() {
        var splitter = OutputLineSplitter()
        var out: [String] = []
        for byte in Array("Open ".utf8) + [0xFF] + Array(" https://example.com/device\n".utf8) {
            if let line = splitter.append(byte) { out.append(line) }
        }
        XCTAssertEqual(out.count, 1)
        XCTAssertTrue(out.first?.hasSuffix("https://example.com/device") == true)
    }

    /// Output with no line breaks at all can't grow the buffer forever, and the
    /// forced split never cuts a character in half.
    func testEndlessLineIsCappedOnACharacterBoundary() {
        // The odd "a" puts the cap in the middle of a 2-byte "é".
        let text = "a" + String(repeating: "é", count: OutputLineSplitter.maxLineBytes)
        let lines = split(text)
        XCTAssertGreaterThan(lines.count, 1)
        XCTAssertEqual(lines.joined(), text)
        XCTAssertFalse(lines.joined().contains("\u{FFFD}"))
    }

    func testCompleteCharacterPrefixLength() {
        let euro = Array("€".utf8)  // 3 bytes
        XCTAssertEqual(OutputLineSplitter.completeCharacterPrefixLength(Array("ab".utf8) + euro), 5)
        XCTAssertEqual(OutputLineSplitter.completeCharacterPrefixLength(Array("ab".utf8) + euro.prefix(2)), 2)
        XCTAssertEqual(OutputLineSplitter.completeCharacterPrefixLength([]), 0)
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

/// Installs run as hidden processes too. They used to block the runner until they
/// ended, so Cancel did nothing, and a cancel then looked like a failed install.
final class GuidedInstallCancelTests: XCTestCase {

    private var scriptDirectory: URL!

    override func setUpWithError() throws {
        scriptDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("install-stub-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: scriptDirectory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: scriptDirectory)
    }

    /// A stand-in for `brew`: `installViaHomebrew` runs it as `<script> install <formula>`.
    private func stubInstaller(_ body: String) throws -> URL {
        let url = scriptDirectory.appendingPathComponent("brew")
        try "#!/bin/sh\n\(body)\n".write(to: url, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
        return url
    }

    private static func collect(_ events: AsyncStream<InstallEvent>) async -> [InstallEvent] {
        var all: [InstallEvent] = []
        for await event in events { all.append(event) }
        return all
    }

    func testCancelDuringAnInstallStopsItQuicklyWithoutAFailure() async throws {
        let runner = GuidedInstallRunner()
        let brew = try stubInstaller("echo starting; sleep 30; echo done")
        let events = try await runner.installViaHomebrew(brewPath: brew, formula: "node")

        let collector = Task { await Self.collect(events) }
        try await Task.sleep(for: .milliseconds(400))

        let cancelStarted = Date()
        await runner.cancel()
        XCTAssertLessThan(Date().timeIntervalSince(cancelStarted), 1, "cancel() waited for the install")

        let all = await collector.value
        XCTAssertLessThan(Date().timeIntervalSince(cancelStarted), 5)
        for event in all {
            switch event {
            case .failed(let reason): XCTFail("cancel reported as failure: \(reason)")
            case .completed: XCTFail("cancelled install reported as completed")
            case .progress, .log: break
            }
        }
    }

    /// `cancel()` arriving before the install's process has started (Back right
    /// after Continue) used to find nothing to stop; the install then ran to the
    /// end and reported `.completed`. The stub records that it ran in a file.
    func testCancelRightAfterStartingAnInstallMeansItNeverRuns() async throws {
        let runner = GuidedInstallRunner()
        let ran = scriptDirectory.appendingPathComponent("ran")
        let brew = try stubInstaller("sleep 0.2; touch '\(ran.path)'")
        let events = try await runner.installViaHomebrew(brewPath: brew, formula: "node")
        await runner.cancel()

        let all = await Self.collect(events)
        for event in all {
            switch event {
            case .failed(let reason): XCTFail("cancel reported as failure: \(reason)")
            case .completed: XCTFail("cancelled install reported as completed")
            case .progress, .log: break
            }
        }
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertFalse(FileManager.default.fileExists(atPath: ran.path), "the cancelled install ran")
    }

    /// Same for a sign-in command (`codex login`, `gemini`): stopping it while it
    /// was being relaunched used to leave the new copy running behind the user.
    func testCancelRightAfterStartingACommandMeansItNeverRuns() async throws {
        let runner = GuidedInstallRunner()
        let ran = scriptDirectory.appendingPathComponent("ran")
        let handle = try await runner.runCommand(
            executable: URL(fileURLWithPath: "/bin/sh"),
            args: ["-c", "sleep 0.2; touch '\(ran.path)'"])
        await runner.cancel()

        var exitCodes: [Int32] = []
        for await event in handle.events {
            if case .exited(let code) = event { exitCodes.append(code) }
        }
        XCTAssertFalse(exitCodes.contains(0), "the cancelled command ran to the end")
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertFalse(FileManager.default.fileExists(atPath: ran.path), "the cancelled command ran")
    }

    /// A cancel only stops launches made before it: the next command still runs.
    func testACommandStartedAfterACancelStillRuns() async throws {
        let runner = GuidedInstallRunner()
        await runner.cancel()
        let handle = try await runner.runCommand(executable: URL(fileURLWithPath: "/usr/bin/true"), args: [])
        var exitCodes: [Int32] = []
        for await event in handle.events {
            if case .exited(let code) = event { exitCodes.append(code) }
        }
        XCTAssertEqual(exitCodes, [0])
    }

    func testAFailingInstallStillReportsWhy() async throws {
        let runner = GuidedInstallRunner()
        let brew = try stubInstaller("""
        echo 'npm error code E404' >&2
        echo 'npm error 404 Not Found - GET https://registry.npmjs.org/nope' >&2
        echo 'npm error A complete log of this run can be found in: /tmp/x.log' >&2
        exit 1
        """)
        let all = await Self.collect(try await runner.installViaHomebrew(brewPath: brew, formula: "x"))

        guard case .failed(let reason) = all.last else { return XCTFail("expected .failed, got \(all)") }
        XCTAssertEqual(reason, "404 Not Found - GET https://registry.npmjs.org/nope")
    }

    func testASuccessfulInstallCompletes() async throws {
        let runner = GuidedInstallRunner()
        let brew = try stubInstaller("echo \"$1 $2\"")
        let all = await Self.collect(try await runner.installViaHomebrew(brewPath: brew, formula: "gh"))

        guard case .completed = all.last else { return XCTFail("expected .completed, got \(all)") }
        XCTAssertTrue(all.contains { if case .log("install gh") = $0 { return true }; return false })
    }

    /// Output must arrive while the install runs, not when it ends. `FileHandle.bytes`
    /// held pipe output until exit in most runs, so this used to take 30 seconds.
    func testInstallOutputArrivesBeforeTheProcessEnds() async throws {
        let runner = GuidedInstallRunner()
        let brew = try stubInstaller("echo first; sleep 30")
        let events = try await runner.installViaHomebrew(brewPath: brew, formula: "x")

        let started = Date()
        var sawFirst = false
        for await event in events {
            if case .log("first") = event {
                sawFirst = true
                await runner.cancel()
            }
        }
        XCTAssertTrue(sawFirst)
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
    }

    func testNpmNetworkFailuresGetPlainWords() {
        let reason = GuidedInstallRunner.failureReason(from: [
            "npm error code ENOTFOUND",
            "npm error network If you are behind a proxy, please make sure that the 'proxy' config is set properly.",
            "npm error A complete log of this run can be found in: /x.log",
        ])
        XCTAssertEqual(reason, "Couldn't download it. Check your internet connection and try again.")
    }

    func testNonNpmStderrPassesThrough() {
        XCTAssertEqual(
            GuidedInstallRunner.failureReason(from: ["curl: (6) Could not resolve host: claude.ai"]),
            "curl: (6) Could not resolve host: claude.ai")
        XCTAssertNil(GuidedInstallRunner.failureReason(from: []))
    }
}
