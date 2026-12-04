import Foundation
import CoreServices

/// Watches the coding tools' local folders recursively for file system activity
/// using FSEvents: ~/.claude (conversation writes happen deep in
/// ~/.claude/projects/<hash>/), Codex's session logs and Gemini CLI's chats. Any of
/// them in use counts as activity, so polling slows when idle and speeds up again on
/// activity — for Codex and Gemini users too, not only Claude Code's.
final class ActivityMonitor: @unchecked Sendable {

    private var stream: FSEventStreamRef?
    private let paths: [String]
    private let onChange: @Sendable () -> Void
    private let queue = DispatchQueue(label: "com.tokenomics.activity-monitor", qos: .utility)

    /// Box to safely pass the callback through FSEvents' C callback context.
    private final class CallbackBox {
        let handler: @Sendable () -> Void
        init(_ handler: @escaping @Sendable () -> Void) { self.handler = handler }
    }
    private var retainedBox: Unmanaged<CallbackBox>?

    static let defaultPaths = [
        "\(NSHomeDirectory())/.claude",
        "\(NSHomeDirectory())/.codex/sessions",
        "\(NSHomeDirectory())/.gemini/tmp"
    ]

    init(paths: [String] = ActivityMonitor.defaultPaths, onChange: @escaping @Sendable () -> Void) {
        // Tools that aren't installed have no folder to watch.
        self.paths = paths.filter { FileManager.default.fileExists(atPath: $0) }
        self.onChange = onChange
    }

    deinit { stop() }

    func start() {
        guard stream == nil, !paths.isEmpty else { return }

        let box = CallbackBox(onChange)
        let boxUnmanaged = Unmanaged.passRetained(box)
        retainedBox = boxUnmanaged

        var context = FSEventStreamContext(
            version: 0,
            info: boxUnmanaged.toOpaque(),
            retain: nil,
            release: nil,
            copyDescription: nil
        )

        let callback: FSEventStreamCallback = { _, info, _, _, _, _ in
            guard let info else { return }
            Unmanaged<CallbackBox>.fromOpaque(info).takeUnretainedValue().handler()
        }

        guard let stream = FSEventStreamCreate(
            nil,
            callback,
            &context,
            paths as CFArray,
            FSEventsGetCurrentEventId(),
            5.0, // Coalesce events within 5-second windows
            UInt32(kFSEventStreamCreateFlagNoDefer)
        ) else {
            boxUnmanaged.release()
            retainedBox = nil
            return
        }

        FSEventStreamSetDispatchQueue(stream, queue)
        FSEventStreamStart(stream)
        self.stream = stream
    }

    func stop() {
        if let stream {
            FSEventStreamStop(stream)
            FSEventStreamInvalidate(stream)
            FSEventStreamRelease(stream)
            self.stream = nil
        }
        if let box = retainedBox {
            box.release()
            retainedBox = nil
        }
    }
}
