import Foundation

/// Splits a CLI's output into lines as bytes arrive, and also hands back a
/// prompt the CLI is waiting on before its newline exists.
///
/// Interactive CLIs ask on the same line they read the answer from
/// (`Do you want to continue? [Y/n]: `) and then block, so the newline never
/// comes until someone answers. A plain line reader would hold that text
/// forever. A pending fragment that ends like a prompt is delivered at once;
/// whatever follows on the same line arrives as its own fragment later.
struct OutputLineSplitter {
    private var buffer: [UInt8] = []

    /// Endings that mean "waiting for a yes/no" (after trimming trailing spaces).
    /// Deliberately narrow: a bare ":" would split lines like gh's
    /// "copy your one-time code: ABCD-1234", which the device-code scanner needs whole.
    private static let promptEndings = ["[Y/n]:", "[y/N]:", "[Y/n]", "[y/N]", "(Y/n):", "(y/N):", "(Y/n)", "(y/N)"]

    /// Feed one byte. Returns a complete line, or a prompt fragment, when one is ready.
    mutating func append(_ byte: UInt8) -> String? {
        if byte == UInt8(ascii: "\n") || byte == UInt8(ascii: "\r") {
            return flush()
        }
        buffer.append(byte)
        // Check on ":" ("[Y/n]:") and space ("[Y/n] ") only — not on "]", which
        // would fire before a following ":" and leave a stray ":" fragment.
        let checkpoints: Set<UInt8> = [UInt8(ascii: " "), UInt8(ascii: ":")]
        guard checkpoints.contains(byte), let text = decoded(), Self.looksLikePrompt(text) else {
            return nil
        }
        return flush()
    }

    /// Whatever is left when the stream ends.
    mutating func finish() -> String? { flush() }

    private mutating func flush() -> String? {
        defer { buffer.removeAll(keepingCapacity: true) }
        guard let text = decoded() else { return nil }
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? nil : text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func decoded() -> String? {
        String(bytes: buffer, encoding: .utf8)
    }

    static func looksLikePrompt(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        // Strip ANSI styling so a colored prompt still matches.
        let plain = trimmed.replacingOccurrences(
            of: "\u{1B}\\[[0-9;?]*[A-Za-z]", with: "", options: .regularExpression)
        return promptEndings.contains { plain.hasSuffix($0) }
    }
}
