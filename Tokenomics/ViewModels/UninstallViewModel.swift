import Observation

/// Owns one uninstall from the click to the quit.
///
/// Lives outside the window on purpose: once removal starts the app has to
/// quit, even if the person closes the window while it's still working. A
/// window-owned `@State` can't do that: once the window is gone nothing would
/// see the run finish, and a menu-bar app would keep running from the Trash.
/// Shared, so reopening the window mid-run shows the run instead of offering a
/// second Uninstall.
@MainActor
@Observable
final class UninstallViewModel {

    static let shared = UninstallViewModel()

    private(set) var phase: UninstallView.Phase = .confirming

    /// Set when the window closes while removal is still running.
    @ObservationIgnored private var quitWhenFinished = false

    @ObservationIgnored private let run: @MainActor () async -> Bool
    @ObservationIgnored private let quit: @MainActor () -> Void

    /// - Parameters:
    ///   - run: Does the removal; returns whether the app reached the Trash.
    ///   - quit: Ends the app. Both are injectable so tests can drive the
    ///     lifecycle without uninstalling anything.
    init(
        run: @escaping @MainActor () async -> Bool = { await UninstallService.live.uninstall() },
        quit: @escaping @MainActor () -> Void = { UninstallService.quit() }
    ) {
        self.run = run
        self.quit = quit
    }

    func uninstall() {
        guard phase == .confirming else { return }
        phase = .working
        Task {
            let trashed = await run()
            if quitWhenFinished {
                quit()
            } else {
                phase = .done(appTrashed: trashed)
            }
        }
    }

    /// The window closed (Cancel, ⌘W or the red button). Before anything is
    /// removed that's just a cancel; afterwards the app must not outlive it.
    func windowClosed() {
        switch phase {
        case .confirming: break
        case .working: quitWhenFinished = true
        case .done: quit()
        }
    }

    func done() {
        quit()
    }
}
