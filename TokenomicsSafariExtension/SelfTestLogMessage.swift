#if DEBUG
import Foundation

// MARK: - SelfTestLogMessage

/// A self-test line from a `--diagnostics` build of the extension
/// (`extension/src/diagnostics/native-log.ts`), to be written to the unified
/// log so a developer can read a run with `log show` instead of asking the
/// user to copy the report. Debug builds only: in Release this type doesn't
/// exist and the message falls through to the bridge decoder, which rejects it.
///
/// Wire shapes:
/// - `{ "kind": "diagnostics", "runId": String, "seq": Int, "line": String }`
/// - `{ "kind": "diagnostics", "runId": String, "done": true, "total": Int, "missing": [Int]? }`
///   (`missing`: seq numbers the extension couldn't deliver, even after a retry)
struct SelfTestLogMessage: Equatable, Sendable {
    let runId: String
    let entry: Entry

    enum Entry: Equatable, Sendable {
        case line(seq: Int, text: String)
        case done(total: Int, missing: [Int])
    }

    /// The extension caps lines too; this guards the log against anything else.
    static let maxLineLength = 500
    static let maxRunIdLength = 64
    /// Enough to see which lines went missing without letting one message flood the log.
    static let maxMissingListed = 100

    private struct Wire: Decodable {
        let kind: String
        let runId: String
        let seq: Int?
        let line: String?
        let done: Bool?
        let total: Int?
        let missing: [Int]?
    }

    /// Nil for anything that isn't a well-formed self-test message, including
    /// every bridge request (they have no `kind`).
    static func parse(_ data: Data) -> SelfTestLogMessage? {
        guard let wire = try? JSONDecoder().decode(Wire.self, from: data),
              wire.kind == "diagnostics" else { return nil }
        let runId = oneLine(wire.runId, max: maxRunIdLength)
        guard !runId.isEmpty else { return nil }
        if wire.done == true {
            let missing = Array((wire.missing ?? []).prefix(maxMissingListed))
            return SelfTestLogMessage(runId: runId, entry: .done(total: wire.total ?? 0, missing: missing))
        }
        guard let seq = wire.seq, let line = wire.line else { return nil }
        return SelfTestLogMessage(runId: runId, entry: .line(seq: seq, text: oneLine(line, max: maxLineLength)))
    }

    /// `selftest <runId> <seq> <line>`, or `selftest <runId> done <total>`
    /// followed by ` missing <seq>,<seq>,…` when lines didn't arrive.
    var logText: String {
        switch entry {
        case .line(let seq, let text):
            return "selftest \(runId) \(seq) \(text)"
        case .done(let total, let missing):
            let listed = missing.isEmpty ? "" : " missing " + missing.map(String.init).joined(separator: ",")
            return "selftest \(runId) done \(total)\(listed)"
        }
    }

    private static func oneLine(_ text: String, max: Int) -> String {
        let flattened = text
            .components(separatedBy: .newlines)
            .joined(separator: " ")
            .trimmingCharacters(in: .whitespaces)
        return String(flattened.prefix(max))
    }
}
#endif
