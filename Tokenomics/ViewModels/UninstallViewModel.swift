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
        run: { progress in await UninstallService.live.uninstall(progress: progress) },
        quit: { UninstallService.quit() },
        showWindow: { UninstallWindowOpener.open() },
        pacing: .live
    )

    typealias Step = UninstallService.Step

    /// The check-off is timed for a person reading it, not for the computer:
    /// steps can finish in a tenth of a second, which would read as one flash.
    struct Pacing {
        /// Least time between two checks (the first counts from the click), and
        /// how long the last check stays up before the done screen.
        var interval: Duration
        var now: @MainActor () -> ContinuousClock.Instant
        /// Takes a deadline rather than a duration, so a sleep that starts late
        /// still ends on time.
        var sleep: @MainActor (_ until: ContinuousClock.Instant) async -> Void

        static var live: Pacing {
            Pacing(
                interval: .milliseconds(800),
                now: { .now },
                sleep: { try? await Task.sleep(until: $0, clock: .continuous) }
            )
        }
    }

    private(set) var phase: UninstallView.Phase = .confirming

    /// Set when the window closes while removal is still running; cleared if it
    /// opens again before the run finishes, so that window gets the done screen.
    @ObservationIgnored private var windowClosedWhileWorking = false

    /// A quit (⌘Q, the popover's Quit, logout, restart) that arrived mid-run and
    /// is being held until the run finishes.
    @ObservationIgnored private var pendingTerminationReply: (@MainActor () -> Void)?

    /// The pause in progress, if any, so a close or quit can cut it short. The
    /// token stops a stale timer from ending a later pause.
    @ObservationIgnored private var pacingWake: (token: Int, continuation: CheckedContinuation<Void, Never>)?
    @ObservationIgnored private var pacingTokens = 0

    /// Runs once when removal starts, before anything is deleted: stops the app's
    /// own writers (bridge heartbeat and pending writes, polling, widget writes, the
    /// extension-file watcher) so they can't recreate what the uninstall removes.
    /// Set by the app at launch, where those services live; tests set a fake. The
    /// quit-time sweep (`UninstallService`) still runs as the backstop.
    @ObservationIgnored var stopWriters: (@MainActor () async -> Void)?

    @ObservationIgnored private let run: @MainActor (_ progress: @escaping @Sendable (Step) -> Void) async -> Bool
    @ObservationIgnored private let quit: @MainActor () -> Void
    @ObservationIgnored private let showWindow: @MainActor () -> Void
    @ObservationIgnored private let pacing: Pacing

    /// - Parameters:
    ///   - run: Does the removal, calling `progress` as each step finishes;
    ///     returns whether the app reached the Trash.
    ///   - quit: Ends the app.
    ///   - showWindow: Brings the uninstall window back, for a run that ends
    ///     with the app still in place after its window was closed.
    ///   - pacing: Timing of the check-off.
    ///   All injectable so tests can drive the lifecycle without uninstalling
    ///   anything or waiting in real time. No defaults on purpose: see `shared`.
    init(
        run: @escaping @MainActor (_ progress: @escaping @Sendable (Step) -> Void) async -> Bool,
        quit: @escaping @MainActor () -> Void,
        showWindow: @escaping @MainActor () -> Void,
        pacing: Pacing
    ) {
        self.run = run
        self.quit = quit
        self.showWindow = showWindow
        self.pacing = pacing
    }

    func uninstall() {
        guard phase == .confirming else { return }
        phase = .working(checked: 0)
        let (finishedSteps, progress) = AsyncStream.makeStream(of: Step.self)
        let stopWriters = stopWriters
        let work = Task {
            if let stopWriters { await stopWriters() }
            let trashed = await run { progress.yield($0) }
            // A run that skipped its reports (the test-process guard) is still
            // over, so every row may check.
            progress.finish()
            return trashed
        }
        Task {
            let lastCheck = await checkOffRows(as: finishedSteps)
            let trashed = await work.value
            await pause(until: lastCheck + pacing.interval)
            finish(trashed: trashed)
        }
    }

    // MARK: - Check-off

    /// Checks the rows top to bottom. A row checks once the work for it and
    /// every row above it has finished (so a check never runs ahead of the
    /// removal, whatever order the steps finish in) and the pacing allows.
    /// Returns when the last row was checked.
    private func checkOffRows(as finishedSteps: AsyncStream<Step>) async -> ContinuousClock.Instant {
        var finished: Set<Step> = []
        var reportsEnded = false
        var reports = finishedSteps.makeAsyncIterator()
        var lastCheck = pacing.now()
        for (index, _) in Step.allCases.enumerated() {
            let needed = Set(Step.allCases.prefix(index + 1))
            while !reportsEnded && !needed.isSubset(of: finished) {
                if let step = await reports.next() {
                    finished.insert(step)
                } else {
                    reportsEnded = true
                }
            }
            await pause(until: lastCheck + pacing.interval)
            phase = .working(checked: index + 1)
            lastCheck = pacing.now()
        }
        return lastCheck
    }

    /// The pacing only exists for someone watching. With the window closed or a
    /// quit waiting, the run ends as soon as the removal does.
    private var isWatched: Bool {
        !windowClosedWhileWorking && pendingTerminationReply == nil
    }

    private func pause(until deadline: ContinuousClock.Instant) async {
        guard isWatched, deadline > pacing.now() else { return }
        pacingTokens += 1
        let token = pacingTokens
        await withCheckedContinuation { continuation in
            pacingWake = (token, continuation)
            Task {
                await pacing.sleep(deadline)
                endPause(token: token)
            }
        }
    }

    /// Ends the current pause; with a token, only if it's still that pause.
    private func endPause(token: Int? = nil) {
        guard let wake = pacingWake, token == nil || token == wake.token else { return }
        pacingWake = nil
        wake.continuation.resume()
    }

    private func finish(trashed: Bool) {
        phase = .done(appTrashed: trashed)
        if pendingTerminationReply != nil {
            releasePendingTermination()
        } else if windowClosedWhileWorking {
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
        case .working:
            windowClosedWhileWorking = true
            endPause()
        case .done: quit()
        }
    }

    func done() {
        quit()
    }

    // MARK: - Quit requests

    /// Asked by `applicationShouldTerminate`. Returns true when the app may quit
    /// now. While removal is running it returns false and calls `reply` when the
    /// run finishes, so a quit can't cut the cleanup off partway.
    func shouldTerminateNow(replyWhenFinished reply: @escaping @MainActor () -> Void) -> Bool {
        guard case .working = phase else { return true }
        pendingTerminationReply = reply
        endPause()
        return false
    }

    /// Lets a held quit go now, whether or not the run has finished. Used at the
    /// end of the run and by the app delegate's time limit; a no-op once replied.
    func releasePendingTermination() {
        guard let reply = pendingTerminationReply else { return }
        pendingTerminationReply = nil
        reply()
    }
}
