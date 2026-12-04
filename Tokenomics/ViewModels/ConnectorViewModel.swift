import SwiftUI
import os

/// Drives one provider's connector flow. Owns the polling timer that re-checks
/// the connector's state machine, marshals state from the provider's actor back
/// to the main actor for SwiftUI, and manages post-connection chaining
/// (Add another provider / I'm all set).
@MainActor
@Observable
final class ConnectorViewModel: Identifiable {
    /// Stable identifier so SwiftUI's `.sheet(item:)` can uniquely track this VM.
    let id = UUID()

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "ConnectorViewModel")

    // MARK: - Published state

    private(set) var step: ConnectorStep = .detecting

    /// Latest rejected API-key paste, shown inline on the paste step. Carries an id so
    /// two identical failures in a row still register as a change in the view.
    private(set) var keySubmitFailure: APIKeySubmitFailure?

    /// Display name shown in the connector header.
    let providerName: String

    /// Name used to frame the whole flow (window title + waiting copy). Equals
    /// `providerName` for most connectors; the browser-extension connector
    /// overrides it so its multi-provider flow isn't labelled "ChatGPT".
    let flowDisplayName: String

    /// Success-screen copy, supplied by the connector (defaults derive from the
    /// provider name).
    let successTitle: String
    let successSubtitle: String

    /// Label for the primary button on the success screen. It must describe where
    /// `.addAnother` actually goes, which depends on the launching hub: the
    /// synthesis plan ("Continue Setup") vs. the provider chooser ("Add another
    /// provider"). Set by the container at creation.
    let continueLabel: String

    let providerId: ProviderId

    let pipelineKind: ConnectorPipelineKind

    /// Stepper segment labels, read once from the connector at init.
    /// Stored so `stepperItems` stays a simple computed property on MainActor.
    private let labels: (step1: String, step2: String, step3: String, step4: String)

    // MARK: - Stepper

    /// Maps the current step to the 4-segment onboarding stepper items shown
    /// across the top of every connector screen. Returns an empty array for
    /// `.skipped`, which is dismissed before it paints.
    var stepperItems: [OnboardingStepperItem] {
        let labels = [labels.step1, labels.step2, labels.step3, labels.step4]
        let segment: Int
        let isError: Bool
        if case .failed(let error) = step {
            segment = failedSegment(for: error)
            isError = true
        } else if let live = activeSegment(for: step) {
            segment = live
            isError = false
        } else {
            return []
        }
        return labels.enumerated().map { index, label in
            let state: OnboardingStepperItem.State
            if index < segment {
                state = .completed
            } else if index == segment {
                state = isError ? .error : .active
            } else {
                state = .upcoming
            }
            return OnboardingStepperItem(label: label, state: state)
        }
    }

    /// Zero-based stepper segment a live step belongs to: 0 checking, 1 installing
    /// (or getting an API key), 2 signing in, 3 connected. Nil hides the stepper.
    private func activeSegment(for step: ConnectorStep) -> Int? {
        switch step {
        case .detecting:
            return 0
        case .needsAction:
            return needsActionSegment
        case .confirmingInstall(_, _, _, _, _, _, let signInFramed):
            // Sign-in-framed confirm screens (Cursor already installed, Claude's
            // keychain step) come after installing; the rest are installs.
            return signInFramed ? 2 : 1
        case .installingDependency, .installingInTerminal, .installing,
             .openProviderSite, .waitingForExternalApp:
            return 1
        case .pasteAPIKey, .previewExternalSteps, .startingSignIn, .awaitingOAuth,
             .awaitingUserConfirm, .awaitingExternalAuth:
            return 2
        case .connected:
            return 3
        case .skipped, .failed:
            return nil
        }
    }

    /// Which segment turns red for a failure. Errors that only one phase can
    /// produce map directly; the rest use the step the user was actually on.
    private func failedSegment(for error: ConnectorError) -> Int {
        switch error {
        case .cliInstallFailed, .homebrewInstallCancelled, .homebrewNotReachable,
             .caskInstallFailed, .missingPrerequisite, .permissionDenied, .prerequisiteNotFound:
            return 1
        case .oauthCancelled, .oauthFailed, .appNotFound:
            return 2
        case .detectionTimeout:
            // Raised by this view model for whatever step stalled.
            return timedOutStep.flatMap(activeSegment) ?? 2
        case .automationPermissionDenied:
            // Opening Terminal happens both for Homebrew's installer and Claude's sign-in.
            return lastLiveStep.flatMap(activeSegment) ?? 2
        case .unknown, .keychainWriteFailed:
            return lastLiveStep.flatMap(activeSegment) ?? 0
        }
    }

    /// `.needsAction` usually means everything is installed and only sign-in is
    /// left. For these flows its button leads to an install (or "get a key")
    /// screen instead, so the stepper must not claim installing is done.
    static func needsActionSegment(for provider: ProviderId, ghInstalled: () -> Bool) -> Int {
        if provider == .cursor || provider.usesAPIKeyAuth { return 1 }
        if provider == .copilot, !ghInstalled() { return 1 }
        return 2
    }

    // MARK: - Outcome

    /// Emitted when the user chooses what to do after connecting.
    enum Outcome {
        /// User wants to connect another provider next.
        case addAnother
        /// User is done with onboarding.
        case allSet
        /// User skipped this step — orchestrator routes around it.
        case skipped
    }

    private let onOutcome: (Outcome) -> Void

    // MARK: - Internal

    private let connector: any ProviderConnector
    @ObservationIgnored private var pollingTask: Task<Void, Never>?
    @ObservationIgnored private var refreshTask: Task<Void, Never>?

    /// The last step shown that wasn't a failure, so a failure's stepper can point
    /// at the phase it actually happened in.
    private var lastLiveStep: ConnectorStep?

    /// The step that stalled when this view model raised `.detectionTimeout`.
    /// Non-nil only while that timeout is on screen.
    private var timedOutStep: ConnectorStep?

    /// `.skipped` reaches the view model from polls and from tap refreshes; the
    /// container must hear about it once.
    @ObservationIgnored private var didReportSkip = false

    /// Set once the user has left this connector (Back, Cancel, window closed),
    /// so leaving twice doesn't cancel twice. Cleared when the view appears again.
    @ObservationIgnored private var hasLeft = false

    /// Polling cadence while detection / install / OAuth is in progress.
    private let pollInterval: TimeInterval

    /// How long a step may stay unchanged before the flow reports a timeout.
    /// Injected so tests can use tiny limits; production uses `timeoutLimit(for:)`.
    private let timeoutLimit: @Sendable (ConnectorStep) -> TimeInterval?

    /// Delays (seconds) between the quick re-checks after a tap. Some connector
    /// actions await something (a provider check, opening a URL) before their
    /// step changes, so one immediate check can still see the old step.
    private static let quickRefreshDelays: [TimeInterval] = [0, 0.1, 0.25, 0.5]

    private var needsActionSegment: Int {
        Self.needsActionSegment(for: providerId, ghInstalled: { SystemPrerequisiteDetector.ghPath() != nil })
    }

    // MARK: - Init

    init(connector: any ProviderConnector,
         continueLabel: String = "Continue Setup",
         pollInterval: TimeInterval = 1.5,
         timeoutLimit: @escaping @Sendable (ConnectorStep) -> TimeInterval? = ConnectorViewModel.timeoutLimit(for:),
         onOutcome: @escaping (Outcome) -> Void) {
        self.connector = connector
        self.providerId = connector.id
        self.providerName = connector.id.displayName
        self.flowDisplayName = connector.flowDisplayName
        self.successTitle = connector.successTitle
        self.successSubtitle = connector.successSubtitle
        self.continueLabel = continueLabel
        self.pipelineKind = connector.pipelineKind
        // nonisolated — safe to read directly without await
        self.labels = connector.stepperLabels
        self.pollInterval = pollInterval
        self.timeoutLimit = timeoutLimit
        self.onOutcome = onOutcome
    }

    // MARK: - Lifecycle

    /// Call from `.onAppear`. Kicks off the detection / polling loop.
    func start() {
        hasLeft = false
        guard pollingTask == nil else { return }
        pollingTask = Task { [weak self] in
            await self?.runPollingLoop()
        }
    }

    /// Stops polling without touching the connector.
    func stop() {
        pollingTask?.cancel()
        pollingTask = nil
        refreshTask?.cancel()
        refreshTask = nil
    }

    /// The user left this connector by any route: Back, Cancel, closing the
    /// window, or onboarding finishing. Stops polling and cancels the connector
    /// so nothing it started (an install, a `gemini` sign-in) keeps running
    /// behind a screen that's gone. A connected or skipped flow has nothing
    /// left to stop, so it's left alone.
    func leave() {
        stop()
        guard !hasLeft else { return }
        hasLeft = true
        switch step {
        case .connected, .skipped:
            return
        default:
            Task { [connector] in await connector.cancel() }
        }
    }

    // MARK: - User actions

    /// Tap on the primary CTA — kick off whatever the connector needs (open
    /// download URL, start OAuth, run hidden install, etc.).
    func tappedPrimary() {
        runAndRefresh { await $0.performPrimaryAction() }
    }

    /// Cancel from a screen the user stays on. Leaving the connector goes
    /// through `leave()` instead.
    func tappedCancel() {
        runAndRefresh { await $0.cancel() }
    }

    /// Tap on "Continue" in the `.confirmingInstall` step.
    func tappedConfirmInstall() {
        runAndRefresh { await $0.confirmInstall() }
    }

    /// Tap on "I already have this" in the `.confirmingInstall` step.
    func tappedSkipInstall() {
        // Show detecting right away: looking through the login shell can take seconds.
        apply(.detecting)
        runAndRefresh { await $0.skipInstall() }
    }

    /// Tap Continue in `.previewExternalSteps` — connector advances its internal
    /// phase (e.g. Window 3 → Window 4 → opens Terminal → Window 5).
    func tappedAdvancePreview() {
        runAndRefresh { await $0.advancePreview() }
    }

    /// Back from the extension "Connecting" screen (`.awaitingExternalAuth`) →
    /// return to the install step. Cancelling resets the connector to `.none`, so
    /// `currentStep()` reports `.confirmingInstall` again (not an exit from the flow).
    func tappedBackToInstall() {
        runAndRefresh { await $0.cancel() }
    }

    /// Tap "I'm signed in — check now" in `.awaitingExternalAuth` — kicks the
    /// polling loop awake immediately instead of waiting for the next tick.
    func tappedRecheck() {
        Task { [weak self] in
            guard let self else { return }
            let current = await self.connector.currentStep()
            self.apply(current)
        }
    }

    /// Step view's Back tapped on a screen that has a meaningful previous
    /// step within the connector's sub-flow (e.g. Paste API key → Get API key).
    func tappedBackOneStep() {
        runAndRefresh { await $0.goBackOneStep() }
    }

    /// Submits an API key from the `.pasteAPIKey` step.
    /// Calls the connector's `submitAPIKey(_:)`, then forces a state refresh.
    func tappedSubmitAPIKey(_ key: String) {
        Task { [connector, weak self] in
            let result = await connector.submitAPIKey(key)
            guard let self else { return }
            if let message = result.message(providerName: self.providerId.displayName) {
                self.keySubmitFailure = APIKeySubmitFailure(message: message)
            } else {
                self.keySubmitFailure = nil
            }
            let current = await self.connector.currentStep()
            self.apply(current)
        }
    }

    /// Recovery for `.permissionDenied` errors: clears the npm cache first,
    /// then restarts detection. The cache clear resolves bad ownership left
    /// by a prior failed install before retrying.
    func tappedPermissionDeniedRecovery() {
        Task { [connector, weak self] in
            await connector.clearInstallCache()
            await connector.clearFailure()
            guard let self else { return }
            self.timedOutStep = nil
            self.apply(.detecting)
            self.restartPolling()
        }
    }

    /// Tap on the recovery button when in `.failed` state.
    func tappedRecovery() {
        if case .failed(.detectionTimeout) = step, timedOutStep != nil {
            // "Check again" after this view model's own timeout. The connector didn't
            // fail and may still be working (an install, a sign-in CLI waiting on
            // the browser), so it isn't reset: that would stop it. Just look again.
            restartPolling()
            return
        }
        // Clear-failure must complete before polling resumes — otherwise the very
        // first `currentStep()` call sees stale `failedState` and bounces back to
        // `.failed` before the connector can re-detect.
        Task { [connector, weak self] in
            await connector.clearFailure()
            guard let self else { return }
            self.timedOutStep = nil
            self.apply(.detecting)
            self.restartPolling()
        }
    }

    /// Cancel any in-flight polling task and start a fresh one. Used by both
    /// recovery paths because `start()`'s "skip if pollingTask != nil" guard
    /// would otherwise keep us locked to a Task that already returned on
    /// `.failed` — leaving the UI showing `.detecting` with no live polling
    /// loop to drive the state machine forward.
    private func restartPolling() {
        pollingTask?.cancel()
        pollingTask = nil
        start()
    }

    /// Connected — user wants to add another provider.
    func tappedAddAnother() {
        onOutcome(.addAnother)
    }

    /// Connected — user wants to finish.
    func tappedAllSet() {
        onOutcome(.allSet)
    }

    /// Debug-only: force the connector to its connected state so beta/debug
    /// builds can click through every onboarding screen and the synthesis queue
    /// without real auth or an installed extension. Stops polling so the forced
    /// state isn't reverted on the next tick. Gated in the UI by `BuildInfo.showsDebugTools`.
    func debugForceConnect() {
        stop()
        apply(.connected(plan: "Demo"))
    }

    // MARK: - State updates

    private func apply(_ newStep: ConnectorStep) {
        if case .failed = newStep {} else { lastLiveStep = newStep }
        if newStep != .failed(.detectionTimeout) { timedOutStep = nil }
        step = newStep
        if newStep == .skipped, !didReportSkip {
            // Right away, from whichever path saw it first: `.skipped` has no
            // screen of its own, so waiting for the next poll showed a blank one.
            didReportSkip = true
            onOutcome(.skipped)
        }
    }

    /// Runs a connector action and re-reads the step right after it starts, then
    /// a few more times briefly until the screen changes, so a tap never looks
    /// dead while waiting for the next 1.5s poll. The action itself may run for
    /// minutes (an install, a sign-in process), so it isn't awaited.
    private func runAndRefresh(_ action: @escaping @Sendable (any ProviderConnector) async -> Void) {
        let connector = connector
        let before = step
        Task { await action(connector) }
        refreshTask?.cancel()
        refreshTask = Task { [weak self] in
            for delay in Self.quickRefreshDelays {
                if delay > 0 {
                    try? await Task.sleep(for: .seconds(delay))
                } else {
                    // Let the action reach the connector first.
                    await Task.yield()
                }
                guard !Task.isCancelled, let self else { return }
                let current = await connector.currentStep()
                guard !Task.isCancelled else { return }
                self.apply(current)
                if current != before { return }
            }
        }
    }

    // MARK: - Polling

    private func runPollingLoop() async {
        var stateEnteredAt = Date()
        var lastStep: ConnectorStep = .detecting
        var hasTimedOut = false

        while !Task.isCancelled {
            let current = await connector.currentStep()
            guard !Task.isCancelled else { return }

            // After a timeout, keep watching behind the message without changing
            // the screen: a sign-in finished late must still show as connected.
            if hasTimedOut, !Self.endsFlow(current) {
                try? await Task.sleep(for: .seconds(pollInterval))
                continue
            }

            apply(current)
            if Self.endsFlow(current) { return }

            // Reset the clock whenever the state changes so slow user-driven
            // flows (OAuth in browser, reading docs) don't fire a spurious timeout.
            if current != lastStep {
                lastStep = current
                stateEnteredAt = Date()
            }

            if let limit = timeoutLimit(current), Date().timeIntervalSince(stateEnteredAt) > limit {
                timedOutStep = current
                apply(.failed(.detectionTimeout))
                hasTimedOut = true
            }

            try? await Task.sleep(for: .seconds(pollInterval))
        }
    }

    /// Steps after which polling has nothing left to watch.
    private static func endsFlow(_ step: ConnectorStep) -> Bool {
        switch step {
        case .connected, .failed, .skipped: return true
        default: return false
        }
    }

    /// How long a step may sit unchanged before the flow says "This is taking
    /// longer than expected". Nil means never: those screens wait on a choice
    /// the user makes here (install or not, paste a key, open the browser), and
    /// reading or fetching something must not turn into an error.
    nonisolated static func timeoutLimit(for step: ConnectorStep) -> TimeInterval? {
        switch step {
        case .detecting:
            // Includes the login-shell search after "I already have this", which
            // gives up after a few seconds. Past this, something is stuck.
            return 90
        case .startingSignIn:
            return 3 * 60
        case .installing, .installingDependency:
            // `brew install node` on a slow connection, or with dependencies to
            // build, can take many minutes while reporting no progress.
            return 20 * 60
        case .installingInTerminal:
            // Backstop only — above GuidedInstallRunner.homebrewTimeout (25 min),
            // so the runner's specific message wins. A fresh Mac also downloads
            // Command Line Tools here, which can take 15+ minutes.
            return 30 * 60
        case .awaitingOAuth, .awaitingExternalAuth, .waitingForExternalApp:
            return 10 * 60  // the user is in their browser, Terminal, or another app
        case .needsAction, .confirmingInstall, .previewExternalSteps, .awaitingUserConfirm,
             .openProviderSite, .pasteAPIKey, .connected, .failed, .skipped:
            return nil
        }
    }
}

/// A rejected API-key paste, with an id so repeats are distinguishable.
struct APIKeySubmitFailure: Equatable, Sendable {
    let id = UUID()
    let message: String
}
