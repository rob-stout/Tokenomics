import Foundation
import AppKit
import os

// MARK: - Command runner seam

/// The parts of `GuidedInstallRunner` the connectors use. A protocol so tests can
/// drive install and sign-in event streams without running real commands.
protocol ConnectorCommandRunning: Actor {
    func cancel() async
    func runCommand(executable: URL, args: [String], extraEnv: [String: String]?) async throws -> RunCLIHandle
    func installNpmPackage(npmPath: URL, package: String) async throws -> AsyncStream<InstallEvent>
    func installViaHomebrew(brewPath: URL, formula: String, isCask: Bool) async throws -> AsyncStream<InstallEvent>
    func installHomebrew() async throws -> AsyncStream<InstallEvent>
    func installClaudeCodeNative() async throws -> AsyncStream<InstallEvent>
    func clearNpmCache() async
}

extension ConnectorCommandRunning {
    func runCommand(executable: URL, args: [String]) async throws -> RunCLIHandle {
        try await runCommand(executable: executable, args: args, extraEnv: nil)
    }
}

extension GuidedInstallRunner: ConnectorCommandRunning {}

// MARK: - System seam

/// Everything a connector asks of the Mac besides running commands: where tools
/// live, opening Terminal, opening a web page. Production uses `.live`; tests
/// substitute closures so state machines can be driven without touching the
/// real machine.
struct ConnectorSystem: Sendable {
    var homebrewPath: @Sendable () -> URL?
    var npmPath: @Sendable () -> URL?
    var ghPath: @Sendable () -> URL?
    var claudePath: @Sendable () -> URL?
    /// An npm-installed CLI (`codex`, `gemini`): the user's own copy first, then
    /// Tokenomics' private one. Same places the providers' "installed" checks use.
    var cliPath: @Sendable (_ name: String) -> URL?
    /// A slower, wider search through the user's login shell. Used only after the
    /// user says "I already have this", so we look where their Terminal would.
    var findInLoginShell: @Sendable (_ name: String) async -> URL?
    var openTerminal: @Sendable (_ command: String) async -> GuidedInstallRunner.TerminalLaunchResult
    var openURL: @Sendable (URL) async -> Void
    /// First line of `<tool> --version`, or nil if it couldn't be read.
    var toolVersion: @Sendable (URL) async -> String?
    /// Whether a program exists at this path. Used to find a tool Homebrew just
    /// installed next to a `brew` outside the usual places.
    var isExecutable: @Sendable (URL) -> Bool

    static let live = ConnectorSystem(
        homebrewPath: { SystemPrerequisiteDetector.homebrewPath() },
        npmPath: { SystemPrerequisiteDetector.npmPath() },
        ghPath: { SystemPrerequisiteDetector.ghPath() },
        claudePath: { SystemPrerequisiteDetector.claudePath() },
        cliPath: { name in
            SystemPrerequisiteDetector.userInstalledCLIPath(name)
                ?? SystemPrerequisiteDetector.tokenomicsNpmBinPath(name)
        },
        findInLoginShell: { name in await LoginShell.find(name) },
        openTerminal: { command in await GuidedInstallRunner.openInTerminal(command) },
        openURL: { url in await MainActor.run { _ = NSWorkspace.shared.open(url) } },
        // With the PATH sign-in commands get: an nvm-installed `claude` starts with
        // `#!/usr/bin/env node`, and the app's own PATH has no node on it.
        toolVersion: { url in
            await LoginShell.firstOutputLine(
                of: url, args: ["--version"],
                environment: GuidedInstallRunner.environment(for: .interactive, executable: url, extra: nil))
        },
        isExecutable: { url in LoginShell.isExecutableFile(url.path) }
    )
}

extension ConnectorSystem {
    /// A tool `brew install` just added, looked for next to the `brew` that added
    /// it. Homebrew links what it installs into its own `bin`, so a `brew` outside
    /// the usual places (found through the login shell) has its tools there too.
    func installedBesideBrew(_ name: String, brew: URL) -> URL? {
        let url = brew.deletingLastPathComponent().appendingPathComponent(name)
        return isExecutable(url) ? url : nil
    }
}

// MARK: - Login shell

/// Runs short, read-only lookups the way the user's own Terminal would see them.
enum LoginShell {
    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "LoginShell")

    /// The user's login shell from the account record (not `$SHELL`, which a menu-bar
    /// app launched by launchd doesn't reliably have).
    static var path: String {
        getpwuid(getuid()).map { String(cString: $0.pointee.pw_shell) } ?? "/bin/zsh"
    }

    /// The profile file Tokenomics adds `~/.local/bin` to for this shell, or nil
    /// when the shell isn't one we edit. Kept here so the install screen's copy
    /// and the code that edits the file can't disagree.
    static var profileFileName: String? {
        switch URL(fileURLWithPath: path).lastPathComponent {
        case "zsh": return ".zprofile"
        case "bash": return ".bash_profile"
        default: return nil
        }
    }

    /// `command -v <name>` in an interactive login shell, so version managers set
    /// up in `.zshrc` (nvm, mise, asdf) are on PATH. Returns nil on timeout, when
    /// the name is only a builtin, or when the result isn't an executable file.
    static func find(_ name: String, timeout: TimeInterval = 5) async -> URL? {
        guard let command = lookupCommand(for: name) else { return nil }
        let output = await run(URL(fileURLWithPath: path), args: ["-l", "-i", "-c", command], timeout: timeout)
        return executablePath(inLookupOutput: output)
    }

    /// The shell command that prints where `name` lives, or nil for a name that
    /// isn't a plain tool name (it goes into a shell command line).
    ///
    /// **Why the unalias:** for a name the user aliased (`alias ls='ls -G'`,
    /// `alias claude=…`) or wrapped in a function, `command -v` prints the alias or
    /// the bare name instead of a path. Dropping both first, in this throwaway
    /// shell only, makes it report the program on PATH.
    static func lookupCommand(for name: String) -> String? {
        guard !name.isEmpty, name.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }) else {
            return nil
        }
        return "unalias \(name) 2>/dev/null; unset -f \(name) 2>/dev/null; command -v \(name)"
    }

    /// The program path in a lookup's output. Interactive shells can print banners
    /// first, so the answer is the last line that is an absolute path to an
    /// executable file (not a folder, an alias or a function).
    static func executablePath(inLookupOutput output: String?) -> URL? {
        let candidate = output?
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .last { $0.hasPrefix("/") }
        guard let candidate, isExecutableFile(candidate) else { return nil }
        return URL(fileURLWithPath: candidate)
    }

    /// An executable regular file (or a link to one). `isExecutableFile` alone
    /// also accepts folders, which are "executable" in the searchable sense.
    static func isExecutableFile(_ path: String) -> Bool {
        var isDirectory: ObjCBool = false
        return FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory)
            && !isDirectory.boolValue
            && FileManager.default.isExecutableFile(atPath: path)
    }

    /// First non-empty line a tool prints for `args`, or nil on failure/timeout.
    /// `environment` nil means the app's own.
    static func firstOutputLine(
        of executable: URL,
        args: [String],
        environment: [String: String]? = nil,
        timeout: TimeInterval = 10
    ) async -> String? {
        await run(executable, args: args, environment: environment, timeout: timeout)?
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty }
    }

    /// Runs a process with stdin closed and a hard timeout; returns stdout on exit 0.
    private static func run(
        _ executable: URL,
        args: [String],
        environment: [String: String]? = nil,
        timeout: TimeInterval
    ) async -> String? {
        let process = Process()
        process.executableURL = executable
        process.arguments = args
        if let environment { process.environment = environment }
        process.currentDirectoryURL = GuidedInstallRunner.preparedWorkingDirectory()
        process.standardInput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let stdout = Pipe()
        process.standardOutput = stdout

        let (exited, exitContinuation) = AsyncStream<Void>.makeStream()
        process.terminationHandler = { _ in
            exitContinuation.yield()
            exitContinuation.finish()
        }
        do {
            try process.run()
        } catch {
            log.error("Couldn't run \(executable.path, privacy: .public): \(error.localizedDescription, privacy: .public)")
            return nil
        }
        // Drain stdout off the cooperative pool so a chatty shell can't fill the pipe.
        let reader = Task.detached { stdout.fileHandleForReading.readDataToEndOfFile() }
        let watchdog = Task {
            try? await Task.sleep(for: .seconds(timeout))
            if !Task.isCancelled, process.isRunning { process.terminate() }
        }
        for await _ in exited {}
        watchdog.cancel()
        guard process.terminationReason == .exit, process.terminationStatus == 0 else { return nil }
        // A background job the shell started can keep the pipe open after it exits;
        // don't let that hang the lookup.
        guard let data = await firstOf(reader, orNilAfter: 1) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func firstOf(_ task: Task<Data, Never>, orNilAfter seconds: TimeInterval) async -> Data? {
        let once = ResumeOnce<Data?>()
        return await withCheckedContinuation { continuation in
            once.set(continuation)
            Task { once.resume(with: await task.value) }
            Task {
                try? await Task.sleep(for: .seconds(seconds))
                once.resume(with: nil)
            }
        }
    }
}

/// Resumes a continuation exactly once, whichever racer gets there first.
private final class ResumeOnce<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Value, Never>?

    func set(_ continuation: CheckedContinuation<Value, Never>) {
        lock.withLock { self.continuation = continuation }
    }

    func resume(with value: Value) {
        let pending: CheckedContinuation<Value, Never>? = lock.withLock {
            defer { continuation = nil }
            return continuation
        }
        pending?.resume(returning: value)
    }
}
