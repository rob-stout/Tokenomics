import Foundation

/// Splits a CLI's output into lines as bytes arrive, and also hands back a
/// prompt the CLI is waiting on before its newline exists.
///
/// Interactive CLIs ask on the same line they read the answer from
/// (`Do you want to continue? [Y/n]: `) and then block, so the newline never
/// comes until someone answers. A plain line reader would hold that text
/// forever. A pending fragment that ends like a prompt is delivered at once;
/// whatever follows on the same line arrives as its own fragment later.
///
/// A lone `\r` means "go back and redraw this line" (spinners, progress bars), so
/// it doesn't end a line: the text before it is held and replaced by the next
/// redraw, and only what a terminal would finally show is delivered when the `\n`
/// (or the end of output) comes. `\r\n` therefore counts as one line end, and a
/// progress bar redrawn a thousand times reaches the handler once.
///
/// Splits only ever happen on ASCII bytes (`\n`, `\r`, space, `:`), which can't
/// occur inside a UTF-8 multi-byte sequence, so a character is never cut in half.
/// The one exception is the length cap, which backs off to a character boundary.
struct OutputLineSplitter {
    private var buffer: [UInt8] = []
    /// Text a `\r` sent back over; shown unless something overwrites it.
    private var overwritable: String?

    /// Output with no line break at all (a CLI drawing with cursor codes) is
    /// delivered in pieces this big, so the buffer can't grow without limit.
    static let maxLineBytes = 16 * 1024

    /// How much of the buffer's end the prompt check reads. Endings are a few
    /// bytes; the rest of the window leaves room for ANSI styling around them.
    private static let promptWindowBytes = 64

    /// Endings that mean "waiting for a yes/no" (after trimming trailing spaces).
    /// Deliberately narrow: a bare ":" would split lines like gh's
    /// "copy your one-time code: ABCD-1234", which the device-code scanner needs whole.
    private static let promptEndings = ["[Y/n]:", "[y/N]:", "[Y/n]", "[y/N]", "(Y/n):", "(y/N):", "(Y/n)", "(y/N)"]

    /// Feed one byte. Returns a complete line, or a prompt fragment, when one is ready.
    mutating func append(_ byte: UInt8) -> String? {
        switch byte {
        case UInt8(ascii: "\n"):
            // Nothing new since a `\r`: the held text is what the line ended as.
            return buffer.isEmpty ? takeOverwritable() : flush()
        case UInt8(ascii: "\r"):
            if let text = clean(decode(buffer)) { overwritable = text }
            buffer.removeAll(keepingCapacity: true)
            return nil
        default:
            break
        }
        buffer.append(byte)
        if buffer.count >= Self.maxLineBytes {
            return flushUpToCharacterBoundary()
        }
        // Check on ":" ("[Y/n]:") and space ("[Y/n] ") only — not on "]", which
        // would fire before a following ":" and leave a stray ":" fragment.
        guard byte == UInt8(ascii: " ") || byte == UInt8(ascii: ":"),
              Self.looksLikePrompt(decode(buffer.suffix(Self.promptWindowBytes))) else {
            return nil
        }
        return flush()
    }

    /// Whatever is left when the stream ends.
    mutating func finish() -> String? {
        buffer.isEmpty ? takeOverwritable() : flush()
    }

    // MARK: - Private

    /// Delivers the buffer; anything a `\r` left behind was drawn over by it.
    private mutating func flush() -> String? {
        defer {
            buffer.removeAll(keepingCapacity: true)
            overwritable = nil
        }
        return clean(decode(buffer))
    }

    private mutating func takeOverwritable() -> String? {
        defer { overwritable = nil }
        return overwritable
    }

    private mutating func flushUpToCharacterBoundary() -> String? {
        let cut = Self.completeCharacterPrefixLength(buffer)
        let head = Array(buffer[..<cut])
        buffer.removeFirst(cut)
        overwritable = nil
        return clean(decode(head))
    }

    /// Length of `bytes` without a trailing, still-incomplete UTF-8 sequence.
    static func completeCharacterPrefixLength(_ bytes: [UInt8]) -> Int {
        var start = bytes.count - 1
        while start > 0, bytes[start] & 0xC0 == 0x80 { start -= 1 }
        guard start >= 0 else { return 0 }
        let lead = bytes[start]
        let expected = lead < 0x80 ? 1 : lead >= 0xF0 ? 4 : lead >= 0xE0 ? 3 : lead >= 0xC0 ? 2 : 1
        return bytes.count - start < expected ? start : bytes.count
    }

    /// Lossy on purpose: one stray non-UTF-8 byte used to make the whole line
    /// undecodable, and it was silently dropped.
    private func decode<C: Collection>(_ bytes: C) -> String where C.Element == UInt8 {
        String(decoding: bytes, as: UTF8.self)
    }

    private func clean(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    static func looksLikePrompt(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        // Strip ANSI styling so a colored prompt still matches.
        let plain = trimmed.replacingOccurrences(
            of: "\u{1B}\\[[0-9;?]*[A-Za-z]", with: "", options: .regularExpression)
        return promptEndings.contains { plain.hasSuffix($0) }
    }
}
