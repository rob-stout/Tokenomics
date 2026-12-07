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
/// - `{ "kind": "diagnostics", "runId": String, "done": true, "total": Int }`
struct SelfTestLogMessage: Equatable, Sendable {
    let runId: String
    let entry: Entry

    enum Entry: Equatable, Sendable {
        case line(seq: Int, text: String)
        case done(total: Int)
    }

    /// The extension caps lines too; this guards the log against anything else.
    static let maxLineLength = 500
    static let maxRunIdLength = 64

    private struct Wire: Decodable {
        let kind: String
        let runId: String
        let seq: Int?
        let line: String?
        let done: Bool?
        let total: Int?
    }

    /// Nil for anything that isn't a well-formed self-test message, including
    /// every bridge request (they have no `kind`).
    static func parse(_ data: Data) -> SelfTestLogMessage? {
        guard let wire = try? JSONDecoder().decode(Wire.self, from: data),
              wire.kind == "diagnostics" else { return nil }
        let runId = oneLine(wire.runId, max: maxRunIdLength)
        guard !runId.isEmpty else { return nil }
        if wire.done == true {
            return SelfTestLogMessage(runId: runId, entry: .done(total: wire.total ?? 0))
        }
        guard let seq = wire.seq, let line = wire.line else { return nil }
        return SelfTestLogMessage(runId: runId, entry: .line(seq: seq, text: oneLine(line, max: maxLineLength)))
    }

    /// `selftest <runId> <seq> <line>`, or `selftest <runId> done <total>`.
    var logText: String {
        switch entry {
        case .line(let seq, let text):
            return "selftest \(runId) \(seq) \(text)"
        case .done(let total):
            return "selftest \(runId) done \(total)"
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
