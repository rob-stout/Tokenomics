import Foundation
import os

/// Runs a short command-line tool and collects its stdout, giving up after a timeout.
///
/// Polling reads credentials through `gh auth token` and `sqlite3`. Without a timeout a
/// tool that never exits (a credential helper waiting on a prompt, a locked database)
/// would hold its provider — and with it that provider's polling — forever. Blocking
/// waits run on a GCD thread, not the Swift cooperative pool. Same kill-timer pattern
/// as `KeychainService.readViaSecurityTool`.
enum TimedProcess {
    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "TimedProcess")

    struct Result: Sendable {
        let status: Int32
        let output: Data
    }

    /// Nil when the tool couldn't launch or was killed for running past `timeout`.
    static func run(
        _ executable: URL,
        arguments: [String],
        timeout: TimeInterval = 5
    ) async -> Result? {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                continuation.resume(returning: runBlocking(executable, arguments: arguments, timeout: timeout))
            }
        }
    }

    private static func runBlocking(_ executable: URL, arguments: [String], timeout: TimeInterval) -> Result? {
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            log.error("\(executable.lastPathComponent, privacy: .public) failed to launch: \(error.localizedDescription, privacy: .public)")
            return nil
        }

        let pid = process.processIdentifier
        let killer = DispatchWorkItem { kill(pid, SIGTERM) }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: killer)
        // Drain stdout before waiting, so a full pipe can't stall the tool.
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        killer.cancel()

        guard process.terminationReason == .exit else {
            log.error("\(executable.lastPathComponent, privacy: .public) did not finish within \(Int(timeout))s")
            return nil
        }
        return Result(status: process.terminationStatus, output: data)
    }
}
