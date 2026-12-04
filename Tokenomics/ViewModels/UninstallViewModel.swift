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

    /// The only place the live closures are wired up, so a test can't reach the
    /// real uninstall by building a model with defaults.
    static let shared = UninstallViewModel(
        run: { await UninstallService.live.uninstall() },
        quit: { UninstallService.quit() },
        showWindow: { UninstallWindowOpener.open() }
    )

    private(set) var phase: UninstallView.Phase = .confirming

    /// Set when the window closes while removal is still running; cleared if it
    /// opens again before the run finishes, so that window gets the done screen.
    @ObservationIgnored private var windowClosedWhileWorking = false

    @ObservationIgnored private let run: @MainActor () async -> Bool
    @ObservationIgnored private let quit: @MainActor () -> Void
    @ObservationIgnored private let showWindow: @MainActor () -> Void

    /// - Parameters:
    ///   - run: Does the removal; returns whether the app reached the Trash.
    ///   - quit: Ends the app.
    ///   - showWindow: Brings the uninstall window back, for a run that ends
    ///     with the app still in place after its window was closed.
    ///   All injectable so tests can drive the lifecycle without uninstalling
    ///   anything. No defaults on purpose: see `shared`.
    init(
        run: @escaping @MainActor () async -> Bool,
        quit: @escaping @MainActor () -> Void,
        showWindow: @escaping @MainActor () -> Void
    ) {
        self.run = run
        self.quit = quit
        self.showWindow = showWindow
    }

    func uninstall() {
        guard phase == .confirming else { return }
        phase = .working
        Task {
            let trashed = await run()
            finish(trashed: trashed)
        }
    }

    private func finish(trashed: Bool) {
        phase = .done(appTrashed: trashed)
        if windowClosedWhileWorking {
            windowClosedWhileWorking = false
            // Quitting silently is only right when there's nothing left to do.
            // Otherwise the person has to be told to drag the app to the Trash.
            if trashed { quit() } else { showWindow() }
        }
    }

    func windowAppeared() {
        windowClosedWhileWorking = false
    }

    /// The window closed (Cancel, ⌘W or the red button). Before anything is
    /// removed that's just a cancel; afterwards the app must not outlive it.
    func windowClosed() {
        switch phase {
        case .confirming: break
        case .working: windowClosedWhileWorking = true
        case .done: quit()
        }
    }

    func done() {
        quit()
    }
}
