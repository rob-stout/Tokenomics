import AppKit
import Foundation
import os

// MARK: - Errors

enum GuidedInstallError: Error, LocalizedError {
    case executableNotFound(URL)
    case processFailed(exitCode: Int32, stderr: String)
    case adminElevationFailed(String)
    case cancelled

    var errorDescription: String? {
        switch self {
        case .executableNotFound(let url):
            return "Executable not found at \(url.path)."
        case .processFailed(let code, let stderr):
            return "Process exited with code \(code). \(stderr)"
        case .adminElevationFailed(let reason):
            return "Admin elevation failed: \(reason)"
        case .cancelled:
            return "Operation cancelled."
        }
    }
}

// MARK: - GuidedInstallRunner

/// Actor wrapping `Process` for running system commands as hidden subprocesses.
///
/// Works with any system binary — brew, npm, node, gh. Callers supply the
/// full path to the executable so there is no PATH-lookup ambiguity.
///
/// npm installs are routed to a per-user prefix (`~/.tokenomics-cli/`) so they
/// never need elevated permissions, regardless of where Homebrew is installed.
///
/// Homebrew itself is the exception: its installer needs the user's password on
/// a real TTY, so it runs in a Terminal window Tokenomics opens (see `installHomebrew()`).
actor GuidedInstallRunner {

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "GuidedInstallRunner")

    // MARK: - Per-user npm prefix

    /// Root of Tokenomics-managed npm installs for system Node.
    ///
    /// Using a home-directory path (not Application Support) so the binaries
    /// land somewhere the system shell PATH can easily be extended to include.
    private static var tokenomicsNpmPrefix: URL {
        URL(fileURLWithPath: NSHomeDirectory())
            .appendingPathComponent(".tokenomics-cli")
    }

    /// The `bin/` directory inside our per-user npm prefix.
    /// Binaries installed via `installNpmPackage` land here.
    static var npmBinDir: URL {
        tokenomicsNpmPrefix.appendingPathComponent("bin")
    }

    // MARK: - Working directory

    /// Empty folder every CLI we start runs in (hidden processes and Terminal alike).
    ///
    /// **Why:** CLIs like `gemini` and `claude` scan their working directory at
    /// startup (project files, memory files, file indexes). Started from `~` or `/`,
    /// that scan walks into Music, Photos, Documents, iCloud Drive and
    /// `~/Library/CloudStorage`, and macOS asks the user about each one — prompts
    /// that look like Tokenomics wants their files. An empty folder gives them
    /// nothing to scan, so no prompts.
    ///
    /// Lives in Application Support (the Mac convention for app data), so
    /// `UninstallService` removes it with the rest of Tokenomics' support files.
    static var cliWorkingDirectory: URL {
        URL(fileURLWithPath: NSHomeDirectory())
            .appendingPathComponent("Library/Application Support/Tokenomics/CLI Workspace")
    }

    /// Creates `cliWorkingDirectory` if needed and returns it. Falls back to the
    /// temporary directory (also outside every protected folder) if creation fails.
    static func preparedWorkingDirectory() -> URL {
        let dir = cliWorkingDirectory
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            return dir
        } catch {
            log.error("[GuidedInstallRunner] Couldn't create CLI workspace: \(error.localizedDescription)")
            return FileManager.default.temporaryDirectory
        }
    }

    // MARK: - In-flight process tracking

    /// The currently-running process, if any. Stored so `cancel()` can terminate it.
    private var runningProcess: Process?

    /// Processes stopped by `cancel()`. An install that ends because the user
    /// cancelled finishes its stream quietly instead of reporting `.failed`, which
    /// connectors would show as an error screen.
    private var cancelledProcesses: Set<ObjectIdentifier> = []

    /// One call that will start a process, registered before that call returns.
    ///
    /// **Why:** the process itself starts a moment later, in a task. A `cancel()`
    /// landing in between (Back right after Continue, a sign-in stopped while it
    /// relaunches) found no process to stop, and the process then started anyway,
    /// untracked, and ran to the end behind the user.
    private struct LaunchID: Hashable, Sendable {
        let id = UUID()
    }

    /// Launches registered but not started yet.
    private var pendingLaunches: Set<LaunchID> = []

    /// Launches `cancel()` stopped before they started.
    private var cancelledLaunches: Set<LaunchID> = []

    private func registerLaunch() -> LaunchID {
        let launch = LaunchID()
        pendingLaunches.insert(launch)
        return launch
    }

    /// Call right before `run()`, with no suspension in between. False means
    /// `cancel()` came first and the process must not start.
    private func claimLaunch(_ launch: LaunchID) -> Bool {
        pendingLaunches.remove(launch)
        return cancelledLaunches.remove(launch) == nil
    }

    // MARK: - Cancel

    /// Terminates the running process, if any, and stops any launch that hasn't
    /// started yet. Safe to call multiple times.
    func cancel() {
        terminalWaitTask?.cancel()
        terminalWaitTask = nil
        cancelledLaunches.formUnion(pendingLaunches)
        pendingLaunches.removeAll()
        guard let process = runningProcess, process.isRunning else { return }
        Self.log.info("[GuidedInstallRunner] Cancelling process \(process.processIdentifier)")
        cancelledProcesses.insert(ObjectIdentifier(process))
        Self.terminateProcessGroup(of: process)
        runningProcess = nil
    }

    /// Whether `cancel()` stopped `process`; forgets it either way.
    private func wasCancelled(_ process: Process) -> Bool {
        cancelledProcesses.remove(ObjectIdentifier(process)) != nil
    }

    /// Stops `process` and everything it started.
    ///
    /// **Why the group:** installs are trees — `bash` running `curl | bash`, npm's
    /// node running install scripts, brew running curl. `terminate()` only reaches
    /// the top one; the children kept running (still downloading) and kept the
    /// output pipes open, so the cancelled install's stream didn't end until they
    /// did. `Process` starts each child as its own process-group leader, so
    /// signalling the group reaches the whole tree and nothing of the app's.
    private static func terminateProcessGroup(of process: Process) {
        let pid = process.processIdentifier
        if pid > 0, getpgid(pid) == pid {
            kill(-pid, SIGTERM)
        } else {
            process.terminate()
        }
    }

    // MARK: - Generic command runner

    /// Runs a system binary and streams its output as typed `RunEvent`s.
    ///
    /// Parses stdout/stderr for OAuth device-code URLs and emits
    /// `.deviceCode(url:code:)` events when found, matching the pattern
    /// established by the legacy embedded-CLI runner.
    ///
    /// - Parameters:
    ///   - executable: Full path to the binary (e.g. `/opt/homebrew/bin/gh`).
    ///   - args: Arguments to pass.
    ///   - extraEnv: Additional environment variables merged on top of the
    ///     base environment. Useful for injecting `npm_config_prefix` etc.
    /// - Returns: A `RunCLIHandle` with the event stream and a stdin writer.
    func runCommand(
        executable: URL,
        args: [String],
        extraEnv: [String: String]? = nil
    ) async throws -> RunCLIHandle {
        guard FileManager.default.isExecutableFile(atPath: executable.path) else {
            throw GuidedInstallError.executableNotFound(executable)
        }

        let stdinPipe = Pipe()
        let stdinHandle = stdinPipe.fileHandleForWriting
        // Writing to a pipe whose reader is gone raises SIGPIPE, which kills the
        // whole app — not an error `try?` can catch. It happens whenever an answer
        // ("y") races the CLI exiting or being cancelled. With this flag the write
        // fails with EPIPE instead, which the `try?` below absorbs.
        _ = fcntl(stdinHandle.fileDescriptor, F_SETNOSIGPIPE, 1)

        let launch = registerLaunch()
        let stream = AsyncStream<RunEvent> { [weak self] continuation in
            guard let self else {
                continuation.finish()
                return
            }

            Task {
                do {
                    try await self.runProcess(
                        launch: launch,
                        executable: executable,
                        args: args,
                        extraEnv: extraEnv,
                        stdinPipe: stdinPipe,
                        continuation: continuation
                    )
                } catch {
                    continuation.yield(.stderr(error.localizedDescription))
                    continuation.yield(.exited(-1))
                    continuation.finish()
                }
            }
        }

        return RunCLIHandle(
            events: stream,
            writeStdin: { input in
                guard let data = input.data(using: .utf8) else { return }
                // try? swallows "broken pipe" if the process exited before write —
                // that's a benign race condition, not a failure.
                try? stdinHandle.write(contentsOf: data)
            }
        )
    }

    // MARK: - npm install

    /// Installs an npm package using the system npm binary with a per-user prefix.
    ///
    /// The per-user prefix (`~/.tokenomics-cli/`) means the install never
    /// requires sudo, even when Homebrew's Node lands in `/opt/homebrew/`.
    ///
    /// - Parameters:
    ///   - npmPath: Full path to the `npm` binary (from `SystemPrerequisiteDetector.npmPath()`).
    ///   - package: The npm package name, e.g. `"@openai/codex"`.
    /// - Returns: An `AsyncStream<InstallEvent>` terminating with `.completed` or `.failed`.
    func installNpmPackage(
        npmPath: URL,
        package: String
    ) async throws -> AsyncStream<InstallEvent> {
        try createDirectoryIfNeeded(at: Self.tokenomicsNpmPrefix)

        let prefixPath = Self.tokenomicsNpmPrefix.path
        let cachePath = Self.tokenomicsNpmPrefix.appendingPathComponent(".npm-cache").path

        let extraEnv: [String: String] = [
            "npm_config_prefix": prefixPath,
            "npm_config_cache": cachePath,
        ]

        let launch = registerLaunch()
        return AsyncStream<InstallEvent> { [weak self] continuation in
            guard let self else {
                continuation.finish()
                return
            }

            Task {
                do {
                    try await self.runNpmInstall(
                        launch: launch,
                        npmPath: npmPath,
                        package: package,
                        extraEnv: extraEnv,
                        continuation: continuation
                    )
                } catch {
                    continuation.yield(.failed(error.localizedDescription))
                    continuation.finish()
                }
            }
        }
    }

    private func runNpmInstall(
        launch: LaunchID,
        npmPath: URL,
        package: String,
        extraEnv: [String: String],
        continuation: AsyncStream<InstallEvent>.Continuation
    ) async throws {
        // stdin is closed and npm has no machine-readable progress, so the shared
        // install runner (indeterminate progress, exit → completed/failed) fits as is.
        try await runInstallProcess(
            launch: launch,
            executable: npmPath,
            args: ["install", "--global", "--no-fund", "--no-audit", package],
            label: "npm install \(package)",
            extraEnv: extraEnv,
            continuation: continuation
        )
    }

    // MARK: - Homebrew formula/cask install

    /// Installs a Homebrew formula or cask and streams progress.
    ///
    /// Runs `brew install [--cask] <formula>` as a hidden subprocess.
    /// Does NOT require admin privileges on Apple Silicon (Homebrew installs
    /// to `/opt/homebrew/` which is user-writable after the Homebrew setup).
    ///
    /// - Parameters:
    ///   - brewPath: Full path to the `brew` binary.
    ///   - formula: Formula or cask name (e.g. `"node"`, `"gh"`).
    ///   - isCask: Pass `true` for cask installs (`brew install --cask`).
    /// - Returns: An `AsyncStream<InstallEvent>` terminating with `.completed` or `.failed`.
    func installViaHomebrew(
        brewPath: URL,
        formula: String,
        isCask: Bool = false
    ) async throws -> AsyncStream<InstallEvent> {
        let args = ["install"] + (isCask ? ["--cask"] : []) + [formula]

        let launch = registerLaunch()
        return AsyncStream<InstallEvent> { [weak self] continuation in
            guard let self else {
                continuation.finish()
                return
            }

            Task {
                do {
                    try await self.runInstallProcess(
                        launch: launch,
                        executable: brewPath,
                        args: args,
                        label: "brew install \(formula)",
                        continuation: continuation
                    )
                } catch {
                    continuation.yield(.failed(error.localizedDescription))
                    continuation.finish()
                }
            }
        }
    }

    // MARK: - Claude Code native installer

    /// Installs Claude Code with Anthropic's native installer
    /// (`curl -fsSL https://claude.ai/install.sh | bash`).
    ///
    /// Runs as the current user — the installer writes only under `$HOME`
    /// (binary symlinked at `~/.local/bin/claude`) and refuses to run under
    /// sudo, so no admin elevation or Homebrew is involved. Verified to run
    /// cleanly without a TTY.
    ///
    /// `pipefail` matters: without it a failed `curl` pipes nothing into
    /// `bash`, which then exits 0 and the install looks successful.
    ///
    /// - Returns: An `AsyncStream<InstallEvent>` terminating with `.completed` or `.failed`.
    func installClaudeCodeNative() async throws -> AsyncStream<InstallEvent> {
        let launch = registerLaunch()
        return AsyncStream<InstallEvent> { [weak self] continuation in
            guard let self else {
                continuation.finish()
                return
            }

            Task {
                let watcher = Task { await Self.watchClaudeDownload(continuation) }
                defer { watcher.cancel() }
                do {
                    try await self.runInstallProcess(
                        launch: launch,
                        executable: URL(fileURLWithPath: "/bin/bash"),
                        args: ["-c", "set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash"],
                        label: "Claude Code native install",
                        continuation: continuation
                    )
                } catch {
                    continuation.yield(.failed(error.localizedDescription))
                    continuation.finish()
                }
            }
        }
    }

    private struct ClaudeReleaseManifest: Decodable {
        struct Platform: Decodable { let size: Int }
        let platforms: [String: Platform]
    }

    /// Anthropic's installer prints nothing while it downloads (`curl -fsSL`), so
    /// progress comes from watching its download grow in `~/.claude/downloads`
    /// against the size in the release manifest. The download is the bulk of the
    /// wait; `claude install` setting up the launcher fills the last 10%. If the
    /// manifest or file names ever change, the bar just stays indeterminate.
    private static func watchClaudeDownload(_ continuation: AsyncStream<InstallEvent>.Continuation) async {
        let base = "https://downloads.claude.ai/claude-code-releases"
        guard let latestURL = URL(string: "\(base)/latest"),
              let (data, _) = try? await URLSession.shared.data(from: latestURL),
              let version = String(data: data, encoding: .utf8)?
                  .trimmingCharacters(in: .whitespacesAndNewlines),
              !version.isEmpty else { return }

        #if arch(arm64)
        let platform = "darwin-arm64"
        #else
        let platform = "darwin-x64"
        #endif

        // The installer fetches a compressed `.zst` when zstd is installed, the raw binary otherwise.
        func size(_ manifest: String) async -> Int? {
            guard let url = URL(string: "\(base)/\(version)/\(manifest)"),
                  let (data, _) = try? await URLSession.shared.data(from: url),
                  let decoded = try? JSONDecoder().decode(ClaudeReleaseManifest.self, from: data) else { return nil }
            return decoded.platforms[platform]?.size
        }
        let rawSize = await size("manifest.json")
        let zstSize = await size("manifest.zst.json")

        let downloads = URL(fileURLWithPath: NSHomeDirectory()).appending(path: ".claude/downloads")
        var shown = 0.0
        while !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(250))
            let files = (try? FileManager.default.contentsOfDirectory(
                at: downloads, includingPropertiesForKeys: [.fileSizeKey])) ?? []
            for file in files where file.lastPathComponent.hasPrefix("claude-\(version)-") {
                guard let total = file.pathExtension == "zst" ? zstSize : rawSize, total > 0,
                      let bytes = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize else { continue }
                // Never step backwards: decompressing the .zst starts a second file at zero.
                let fraction = min(Double(bytes) / Double(total), 1) * 0.9
                if fraction > shown {
                    shown = fraction
                    continuation.yield(.progress(fraction))
                }
            }
        }
    }

    /// Runs an install command as a hidden subprocess and maps its exit to
    /// `.completed` / `.failed`. Shared by npm, brew and the Claude native installer.
    ///
    /// If `cancel()` stopped it, the stream just finishes: the user asked for that,
    /// and `.failed` would put an error screen in front of them.
    private func runInstallProcess(
        launch: LaunchID,
        executable: URL,
        args: [String],
        label: String,
        extraEnv: [String: String]? = nil,
        continuation: AsyncStream<InstallEvent>.Continuation
    ) async throws {
        let process = Process()
        process.executableURL = executable
        process.arguments = args
        process.environment = Self.environment(for: .install, executable: executable, extra: extraEnv)
        process.currentDirectoryURL = Self.preparedWorkingDirectory()
        process.standardInput = Pipe()  // closed: nobody can answer an install's questions

        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe

        // Same reason as `runProcess`: waiting with `waitUntilExit()` held the actor
        // for the whole install, so `cancel()` queued behind it and Cancel did nothing.
        let exitSignal = Self.exitSignal(for: process)

        // From here to `run()` nothing suspends, so `cancel()` can't slip in between.
        guard claimLaunch(launch) else {
            Self.log.info("[GuidedInstallRunner] \(label) cancelled before it started")
            continuation.finish()
            return
        }
        self.runningProcess = process
        continuation.yield(.progress(nil))

        try process.run()
        Self.log.info("[GuidedInstallRunner] \(label) started (pid=\(process.processIdentifier))")

        let stdoutTask = Task.detached {
            await self.streamLines(from: stdoutPipe.fileHandleForReading) { line in
                continuation.yield(.log(line))
            }
        }
        let stderrTask = Task.detached {
            await self.streamLines(from: stderrPipe.fileHandleForReading, keepingLines: true) { line in
                continuation.yield(.log("[stderr] \(line)"))
            }
        }

        for await _ in exitSignal {}
        if self.runningProcess === process { self.runningProcess = nil }

        // Not waiting for the output readers here: a child forked at the instant
        // of the group signal can escape it and hold the pipes open until it ends.
        if wasCancelled(process) {
            Self.log.info("[GuidedInstallRunner] \(label) cancelled by the user")
            continuation.finish()
            return
        }
        _ = await stdoutTask.value
        let stderrLines = await stderrTask.value

        let exitCode = process.terminationStatus
        if process.terminationReason == .exit, exitCode == 0 {
            Self.log.info("[GuidedInstallRunner] \(label) succeeded")
            continuation.yield(.completed)
        } else {
            let reason = Self.failureReason(from: stderrLines)
                ?? "The installer stopped unexpectedly (code \(exitCode))."
            Self.log.error("[GuidedInstallRunner] \(label) failed (exit=\(exitCode)): \(stderrLines.last ?? "")")
            // Surface EACCES as a typed failure token so connectors can classify it.
            if let eacces = extractEACCESPath(from: stderrLines) {
                continuation.yield(.failed("EACCES:\(eacces)"))
            } else {
                continuation.yield(.failed(reason))
            }
        }
        continuation.finish()
    }

    /// A stream that ends when `process` exits. Set it up before `run()` so a
    /// process that exits instantly can't be missed.
    private static func exitSignal(
        for process: Process,
        onExit: @escaping @Sendable () -> Void = {}
    ) -> AsyncStream<Void> {
        let (signal, continuation) = AsyncStream<Void>.makeStream()
        process.terminationHandler = { _ in
            onExit()
            continuation.yield()
            continuation.finish()
        }
        return signal
    }

    /// The stderr line worth showing when an install fails — connectors put it
    /// after "Setup couldn't finish."
    ///
    /// npm always ends with "A complete log of this run can be found in: <path>",
    /// which told the user nothing, and network failures end in proxy advice.
    /// Network trouble gets plain words; otherwise the last meaningful line,
    /// without npm's "npm error" prefix.
    static func failureReason(from stderrLines: [String]) -> String? {
        let networkCodes = ["ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ENETUNREACH"]
        if stderrLines.contains(where: { line in
            line.hasPrefix("npm error code ") && networkCodes.contains { line.hasSuffix($0) }
        }) {
            return "Couldn't download it. Check your internet connection and try again."
        }

        let meaningful = stderrLines.last { line in
            let body = line.replacingOccurrences(of: "npm error", with: "")
                .trimmingCharacters(in: .whitespaces)
            return !body.isEmpty && !line.contains("A complete log of this run can be found in")
        }
        guard let meaningful else { return nil }
        return meaningful.hasPrefix("npm error ")
            ? String(meaningful.dropFirst("npm error ".count))
            : meaningful
    }

    // MARK: - Homebrew itself

    /// `.failed` reason emitted when macOS blocks Tokenomics from controlling
    /// Terminal (Automation permission). Connectors map it to
    /// `ConnectorError.automationPermissionDenied`.
    static let automationDeniedReason = "TERMINAL_AUTOMATION_DENIED"

    /// How long to wait for the Terminal-based Homebrew install before giving up.
    /// Generous because a fresh Mac also downloads Apple's Command Line Tools
    /// (often 5–15 minutes). `ConnectorViewModel`'s stuck threshold for
    /// `.installingInTerminal` sits above this so the runner's message wins.
    static let homebrewTimeout: TimeInterval = 25 * 60

    /// Polling task for the Terminal-based Homebrew install, kept so `cancel()` can stop it.
    private var terminalWaitTask: Task<Void, Never>?

    /// Installs Homebrew by opening Terminal with its official installer, then
    /// waits for the install to finish.
    ///
    /// **Why Terminal and not a hidden process:** Homebrew's installer must run
    /// as the logged-in user — it aborts as root ("Don't run this as root!") —
    /// but it needs `sudo` partway through, which prompts for the password on a
    /// TTY. An AppleScript `with administrator privileges` runs it as root, so it
    /// can never succeed; a hidden `Process` has no TTY for the password. Terminal
    /// gives it both. It also installs Apple's Command Line Tools when missing.
    /// (Homebrew's `.pkg` was ruled out: Apple Silicon + macOS 15+ only, and it
    /// hard-fails without Command Line Tools already installed.)
    ///
    /// **Completion signal:** the Terminal command touches a success or failure
    /// marker file when the installer exits. We watch for those rather than for
    /// `brew` itself, because `bin/brew` appears mid-install — moving on then
    /// would race the installer's own `brew update`.
    ///
    /// - Returns: A stream that emits `.progress(nil)`, then `.completed`, or
    ///   `.failed` (installer error, timeout, or `automationDeniedReason`).
    func installHomebrew() async throws -> AsyncStream<InstallEvent> {
        let (stream, continuation) = AsyncStream<InstallEvent>.makeStream()

        let markerBase = FileManager.default.temporaryDirectory
            .appendingPathComponent("tokenomics-brew-\(UUID().uuidString)")
        let okMarker = markerBase.appendingPathExtension("ok")
        let failMarker = markerBase.appendingPathExtension("failed")
        let installer = #"/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)""#
        let command = "\(installer) && { touch \(Self.shellQuoted(okMarker.path)); echo; "
            + "echo 'Homebrew is installed. You can close this window and go back to Tokenomics.'; } "
            + "|| touch \(Self.shellQuoted(failMarker.path))"

        terminalWaitTask?.cancel()
        let task = Task {
            continuation.yield(.progress(nil))
            Self.log.info("[GuidedInstallRunner] Opening Terminal for Homebrew install")

            switch await Self.openInTerminal(command) {
            case .opened:
                break
            case .automationDenied:
                continuation.yield(.failed(Self.automationDeniedReason))
                continuation.finish()
                return
            case .failed(let message):
                continuation.yield(.failed(message))
                continuation.finish()
                return
            }

            let fm = FileManager.default
            let deadline = Date().addingTimeInterval(Self.homebrewTimeout)
            defer {
                try? fm.removeItem(at: okMarker)
                try? fm.removeItem(at: failMarker)
            }
            while !Task.isCancelled {
                if fm.fileExists(atPath: okMarker.path), SystemPrerequisiteDetector.homebrewPath() != nil {
                    Self.log.info("[GuidedInstallRunner] Homebrew installer finished successfully")
                    continuation.yield(.completed)
                    break
                }
                if fm.fileExists(atPath: failMarker.path) {
                    Self.log.error("[GuidedInstallRunner] Homebrew installer exited with an error")
                    continuation.yield(.failed("Homebrew's installer stopped before finishing. Check the Terminal window for details, then try again."))
                    break
                }
                if Date() > deadline {
                    Self.log.error("[GuidedInstallRunner] Timed out waiting for Homebrew install")
                    continuation.yield(.failed("Homebrew didn't finish installing. If Terminal is still working, let it finish, then try again."))
                    break
                }
                try? await Task.sleep(for: .seconds(2))
            }
            continuation.finish()
        }
        terminalWaitTask = task
        continuation.onTermination = { _ in task.cancel() }
        return stream
    }

    // MARK: - Terminal

    enum TerminalLaunchResult: Sendable {
        case opened
        /// macOS Automation (TCC) denied Tokenomics control of Terminal.
        case automationDenied
        case failed(String)
    }

    /// Opens a new Terminal window running `command` and brings Terminal forward.
    ///
    /// The command runs from `cliWorkingDirectory`, not the home folder a new
    /// Terminal window starts in (see `cliWorkingDirectory` for why).
    ///
    /// The first call triggers macOS's Automation permission prompt ("Tokenomics
    /// wants to control Terminal"). AppleScript blocks while that's up, so this
    /// runs on a global queue rather than tying up an actor.
    static func openInTerminal(_ command: String) async -> TerminalLaunchResult {
        await openInTerminal(command) { await runTerminalScript($0) }
    }

    /// Launches in flight, by command. While the permission prompt is up nothing
    /// visibly happens, so people tap again; each tap used to queue its own
    /// `do script` and they got one Terminal window per tap once they allowed it.
    private static let terminalLaunches =
        OSAllocatedUnfairLock<[String: Task<TerminalLaunchResult, Never>]>(initialState: [:])

    /// `openInTerminal` with the launch step injectable, so the in-flight guard
    /// can be tested without opening Terminal. Calls with the same command while
    /// one is in flight share its launch and its result.
    static func openInTerminal(
        _ command: String,
        launch: @escaping @Sendable (String) async -> TerminalLaunchResult
    ) async -> TerminalLaunchResult {
        let task = terminalLaunches.withLock { launches in
            if let inFlight = launches[command] { return inFlight }
            // Created under the lock, so its own removal below can't run first.
            let task = Task {
                let result = await launch(command)
                terminalLaunches.withLock { $0[command] = nil }
                return result
            }
            launches[command] = task
            return task
        }
        return await task.value
    }

    /// AppleScript that runs `command` (from the CLI workspace) in a Terminal window.
    ///
    /// **Why the "is running" branch:** when Terminal isn't open, the first Apple
    /// event launches it, it opens its usual startup window, and `do script` then
    /// opens a second one — the user got a stray empty window. So when we're the
    /// ones launching it, we wait (up to 3 s) for that startup window and run the
    /// command there. If it doesn't appear or is somehow busy, we fall back to a new
    /// window, which is the old behavior. When Terminal is already open, the user's
    /// windows are left alone and the command gets a new one.
    static func terminalScript(for command: String, workingDirectory: String) -> String {
        let escaped = "cd \(shellQuoted(workingDirectory)) && \(command)"
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        return """
        set theCommand to "\(escaped)"
        set wasRunning to application "Terminal" is running
        tell application "Terminal"
            if wasRunning then
                do script theCommand
            else
                activate
                repeat 30 times
                    if (count of windows) > 0 then exit repeat
                    delay 0.1
                end repeat
                if (count of windows) > 0 and not (busy of selected tab of window 1) then
                    do script theCommand in window 1
                else
                    do script theCommand
                end if
            end if
            activate
        end tell
        """
    }

    private static func runTerminalScript(_ command: String) async -> TerminalLaunchResult {
        let source = terminalScript(for: command, workingDirectory: preparedWorkingDirectory().path)
        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                var error: NSDictionary?
                NSAppleScript(source: source)?.executeAndReturnError(&error)
                guard let error else {
                    continuation.resume(returning: .opened)
                    return
                }
                Self.log.error("[GuidedInstallRunner] Terminal launch error: \(error)")
                let code = error[NSAppleScript.errorNumber] as? Int ?? 0
                let message = error[NSAppleScript.errorMessage] as? String ?? ""
                let lower = message.lowercased()
                if code == -1743 || lower.contains("not authorized") || lower.contains("automation") {
                    continuation.resume(returning: .automationDenied)
                } else {
                    continuation.resume(returning: .failed(message.isEmpty ? "Couldn't open Terminal." : message))
                }
            }
        }
    }

    /// Single-quotes a string for the shell (safe with spaces and quotes).
    static func shellQuoted(_ string: String) -> String {
        "'" + string.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    // MARK: - Quit cleanup

    /// Identifies one started process in the quit registry.
    private struct ProcessGroupID: Hashable, Sendable {
        let id = UUID()
    }

    private struct QuitRegistry {
        var groups: [ProcessGroupID: pid_t] = [:]
        var observerInstalled = false
    }

    private static let quitRegistry = OSAllocatedUnfairLock(initialState: QuitRegistry())

    /// Sign-in CLIs we start are stopped when Tokenomics quits.
    ///
    /// **Why:** they don't end with us. gemini relaunches itself as a child node
    /// and waits for the browser sign-in with a local web server open, so after a
    /// quit mid-sign-in it kept running, orphaned, for as long as its own timeout.
    /// Only sign-in CLIs are tracked: an install that's already underway is left
    /// to finish rather than cut off halfway.
    private static func stopOnQuit(remember group: ProcessGroupID, pid: pid_t) {
        let installObserver = quitRegistry.withLock { registry -> Bool in
            registry.groups[group] = pid
            defer { registry.observerInstalled = true }
            return !registry.observerInstalled
        }
        guard installObserver else { return }
        // The token is never removed: the observer lives as long as the app.
        _ = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification, object: nil, queue: nil
        ) { _ in
            stopTrackedProcessesForQuit()
        }
    }

    private static func stopOnQuit(forget group: ProcessGroupID) {
        quitRegistry.withLock { _ = $0.groups.removeValue(forKey: group) }
    }

    /// Signals every tracked sign-in CLI and its children. Runs at quit.
    static func stopTrackedProcessesForQuit() {
        stopTrackedProcessesForQuit(where: { _ in true })
    }

    /// `stopTrackedProcessesForQuit()` limited to some of the tracked processes,
    /// so a test can stop its own without touching ones other tests are running.
    static func stopTrackedProcessesForQuit(where include: (pid_t) -> Bool) {
        let pids = quitRegistry.withLock { Array($0.groups.values) }.filter(include)
        for pid in pids where pid > 0 && getpgid(pid) == pid {
            kill(-pid, SIGTERM)
        }
    }

    // MARK: - Private process runner

    private func runProcess(
        launch: LaunchID,
        executable: URL,
        args: [String],
        extraEnv: [String: String]?,
        stdinPipe: Pipe,
        continuation: AsyncStream<RunEvent>.Continuation
    ) async throws {
        let process = Process()
        process.executableURL = executable
        process.arguments = args
        process.environment = Self.environment(for: .interactive, executable: executable, extra: extraEnv)
        process.currentDirectoryURL = Self.preparedWorkingDirectory()
        process.standardInput = stdinPipe

        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe

        // Wait for exit without blocking the actor. `waitUntilExit()` would hold the
        // actor for the process's whole life, so `cancel()` couldn't run until a
        // long-lived CLI (the interactive `gemini`) exited on its own — i.e. never.
        // Forgotten the moment it exits, so quitting can never signal a reused pid.
        let processGroup = ProcessGroupID()
        let exitSignal = Self.exitSignal(for: process) { Self.stopOnQuit(forget: processGroup) }

        // From here to `run()` nothing suspends, so `cancel()` can't slip in between.
        // A command stopped before it started ends the way a stopped one does.
        guard claimLaunch(launch) else {
            Self.log.info("[GuidedInstallRunner] \(executable.lastPathComponent) cancelled before it started")
            continuation.yield(.exited(SIGTERM))
            continuation.finish()
            return
        }
        self.runningProcess = process

        try process.run()
        Self.stopOnQuit(remember: processGroup, pid: process.processIdentifier)
        // An instant exit may have run the forget above before this remember.
        if !process.isRunning { Self.stopOnQuit(forget: processGroup) }
        Self.log.info("[GuidedInstallRunner] \(executable.lastPathComponent) \(args.joined(separator: " ")) (pid=\(process.processIdentifier))")

        // One scanner for both pipes: gh prints the code and the URL on separate lines.
        let scanner = DeviceCodeScanner()

        // Both pipes drain on their own threads, so a full one can never stall the CLI.
        let stdoutTask = Task.detached {
            await self.streamLines(from: stdoutPipe.fileHandleForReading) { line in
                continuation.yield(.stdout(line))
                if let event = scanner.scan(line) {
                    continuation.yield(event)
                }
            }
        }

        let stderrTask = Task.detached {
            await self.streamLines(from: stderrPipe.fileHandleForReading) { line in
                continuation.yield(.stderr(line))
                if let event = scanner.scan(line) {
                    continuation.yield(event)
                }
            }
        }

        for await _ in exitSignal {}
        // After a cancel, don't wait for output a stray child might keep open.
        if !wasCancelled(process) {
            _ = await stdoutTask.result
            _ = await stderrTask.result
        }
        // A relaunch may already have replaced this with a newer process; keep that one.
        if self.runningProcess === process { self.runningProcess = nil }

        let exitCode = process.terminationStatus
        Self.log.info("[GuidedInstallRunner] \(executable.lastPathComponent) exited with code \(exitCode)")
        continuation.yield(.exited(exitCode))
        continuation.finish()
    }

    // MARK: - Environment helpers

    /// What a subprocess is for, which decides whether it may ask the user anything.
    enum ProcessKind: Sendable {
        /// npm / brew / the Claude installer: stdin is closed, nobody can answer.
        case install
        /// A sign-in CLI (`gemini`, `codex login`, `gh auth login`) we answer for the user.
        case interactive
    }

    /// Builds the subprocess environment, optionally merging caller-supplied extras.
    ///
    /// Key variables:
    /// - PATH: see `searchPath`. The app's own PATH is too thin when it's opened from Finder.
    /// - HOME: inherits the actual user home so CLIs write auth files to the right place.
    /// - TERM: `dumb` suppresses color and cursor-drawing output we'd have to parse around.
    /// - CI: installs only. Their stdin is a closed pipe, so `CI=true` keeps npm and brew
    ///   from waiting on prompts and drawing spinners — the behavior installs were
    ///   verified with. Sign-in CLIs must NOT get it: gemini reads `CI=true` as "no human
    ///   here" and exits with "Manual authorization is required but the current session
    ///   is non-interactive" instead of asking "Do you want to continue? [Y/n]".
    static func environment(
        for kind: ProcessKind,
        executable: URL?,
        extra: [String: String]?,
        inherited: [String: String] = ProcessInfo.processInfo.environment
    ) -> [String: String] {
        var env: [String: String] = [
            "PATH": searchPath(executable: executable, inherited: inherited["PATH"]),
            "HOME": NSHomeDirectory(),
            "TERM": "dumb",
        ]
        if kind == .install {
            env["CI"] = "true"
        }
        if let lang = inherited["LANG"] {
            env["LANG"] = lang
        }
        if let extra {
            env.merge(extra) { _, new in new }
        }
        return env
    }

    /// The PATH every subprocess gets, using what's installed on this Mac.
    static func searchPath(executable: URL?, inherited: String?) -> String {
        let toolDirectories = [
            SystemPrerequisiteDetector.nodePath(),
            SystemPrerequisiteDetector.npmPath(),
            SystemPrerequisiteDetector.homebrewPath(),
        ].compactMap { $0?.deletingLastPathComponent().path }

        return searchPath(
            executableDirectory: executable?.deletingLastPathComponent().path,
            toolDirectories: toolDirectories,
            home: NSHomeDirectory(),
            inherited: inherited
        )
    }

    /// Builds PATH from its parts, de-duplicated, first occurrence wins.
    ///
    /// **Why not just the app's PATH:** opened from Finder, an app inherits
    /// `/usr/bin:/bin:/usr/sbin:/sbin`. npm and every npm-installed CLI start with
    /// `#!/usr/bin/env node`, so without node's folder on PATH they die with
    /// "env: node: No such file or directory".
    ///
    /// Order matters for which `node` wins: our own bin first (CLIs we installed),
    /// then the folder of the program being run (an nvm `npm` must use the nvm `node`
    /// sitting next to it), then the node/npm/brew folders the detector found, the
    /// usual install locations, the system folders, and finally whatever the app
    /// inherited (more when launched from a shell).
    static func searchPath(
        executableDirectory: String?,
        toolDirectories: [String],
        home: String,
        inherited: String?
    ) -> String {
        let candidates: [String] =
            [npmBinDir.path]
            + [executableDirectory].compactMap { $0 }
            + toolDirectories
            + ["/opt/homebrew/bin", "/usr/local/bin", "\(home)/.local/bin"]
            + ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]
            + (inherited?.split(separator: ":").map(String.init) ?? [])

        var seen = Set<String>()
        return candidates
            .filter { !$0.isEmpty && seen.insert($0).inserted }
            .joined(separator: ":")
    }

    // MARK: - Line streaming

    /// Delivers lines as the process writes them. Reading to end-of-file first would
    /// hold every line until the process exits, so a device code or URL could never
    /// reach the user while the CLI waits for them to act on it.
    ///
    /// A question the CLI is waiting on is delivered too, even without a line
    /// break: gemini prints "Do you want to continue? [Y/n]: " and blocks on stdin,
    /// so a newline-only reader never saw it and the browser never opened.
    ///
    /// With `keepingLines`, also returns every line, for failure classification.
    ///
    /// **Why `read(2)` on a dispatch thread, not `FileHandle.bytes`:** on a pipe,
    /// `bytes` held data back until its buffer filled or the process exited — in a
    /// test, a line written right away arrived only at exit in 19 of 20 runs. That
    /// hid gemini's "[Y/n]" question and device codes, which only matter while the
    /// CLI is still waiting. `read(2)` returns whatever has arrived. The blocking
    /// read runs on a dispatch thread so it never occupies a Swift concurrency thread.
    @discardableResult
    nonisolated private func streamLines(
        from handle: FileHandle,
        keepingLines: Bool = false,
        handler: @escaping @Sendable (String) -> Void
    ) async -> [String] {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: Self.readLines(
                    from: handle.fileDescriptor, keepingLines: keepingLines, handler: handler))
            }
        }
    }

    /// Blocking: reads `descriptor` until end-of-file, delivering lines as they form.
    private static func readLines(
        from descriptor: Int32,
        keepingLines: Bool,
        handler: (String) -> Void
    ) -> [String] {
        var splitter = OutputLineSplitter()
        var kept: [String] = []
        func deliver(_ line: String) {
            handler(line)
            if keepingLines { kept.append(line) }
        }
        var chunk = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = chunk.withUnsafeMutableBytes { read(descriptor, $0.baseAddress, $0.count) }
            if count < 0, errno == EINTR { continue }
            if count < 0 {
                log.error("[GuidedInstallRunner] output read failed: errno \(errno)")
                break
            }
            if count == 0 { break }
            for byte in chunk[..<count] {
                if let line = splitter.append(byte) { deliver(line) }
            }
        }
        if let rest = splitter.finish() { deliver(rest) }
        return kept
    }

    // MARK: - EACCES classification helper

    /// Scans stderr lines for EACCES or "Permission denied" and returns the
    /// offending path if found. Returns nil if no permission error is present.
    ///
    /// npm formats it as: `EACCES: permission denied, mkdir '/some/path'`
    /// brew formats it as: `Permission denied @ rb_file_s_mkdir - /some/path`
    private func extractEACCESPath(from lines: [String]) -> String? {
        for line in lines {
            let lower = line.lowercased()
            guard lower.contains("eacces") || lower.contains("permission denied") else { continue }

            // npm pattern: EACCES: permission denied, <action> '<path>'
            if let range = line.range(of: "'([^']+)'", options: .regularExpression) {
                let match = String(line[range]).trimmingCharacters(in: .init(charactersIn: "'"))
                return match
            }
            // brew pattern: Permission denied @ rb_file_s_mkdir - /path
            // The " - /" sequence precedes the path; slice from the "/" onward.
            if let dashRange = line.range(of: " - /") {
                let pathStart = line.index(dashRange.upperBound, offsetBy: -1)
                let path = String(line[pathStart...]).trimmingCharacters(in: .whitespacesAndNewlines)
                return path
            }
            // Fallback — return the whole line truncated
            return String(line.prefix(80))
        }
        return nil
    }

    /// Removes the Tokenomics npm cache directory so a subsequent npm install
    /// starts clean. Called as the recovery action for `.permissionDenied`.
    func clearNpmCache() async {
        let cacheDir = Self.tokenomicsNpmPrefix.appendingPathComponent(".npm-cache")
        do {
            if FileManager.default.fileExists(atPath: cacheDir.path) {
                try FileManager.default.removeItem(at: cacheDir)
                Self.log.info("[GuidedInstallRunner] Cleared npm cache at \(cacheDir.path)")
            }
        } catch {
            Self.log.error("[GuidedInstallRunner] Failed to clear npm cache: \(error.localizedDescription)")
        }
    }

    // MARK: - Directory helpers

    private func createDirectoryIfNeeded(at url: URL) throws {
        let fm = FileManager.default
        if !fm.fileExists(atPath: url.path) {
            try fm.createDirectory(at: url, withIntermediateDirectories: true)
        }
    }
}
