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
    /// steps that show no stepper (failed, waitingForExternalApp).
    var stepperItems: [OnboardingStepperItem] {
        typealias Item = OnboardingStepperItem
        typealias S = OnboardingStepperItem.State
        let c: S = .completed; let a: S = .active; let u: S = .upcoming
        let l1 = labels.step1; let l2 = labels.step2
        let l3 = labels.step3; let l4 = labels.step4
        switch step {
        case .detecting:
            // Checking the user's Mac for the prerequisites this provider needs.
            return [Item(label: l1, state: a), Item(label: l2, state: u),
                    Item(label: l3, state: u), Item(label: l4, state: u)]
        case .needsAction:
            // All prereqs are present — only sign-in remains. The next user
            // action is the OAuth handoff, so step 3 (Signing in) is active.
            // Steps 1+2 are complete because detection found everything installed.
            return [Item(label: l1, state: c), Item(label: l2, state: c),
                    Item(label: l3, state: a), Item(label: l4, state: u)]
        case .confirmingInstall(_, _, _, _, _, _, let signInFramed):
            if signInFramed {
                // Sign-in-framed confirm screen (e.g. Cursor already installed,
                // just needs sign-in): steps 1+2 are done, step 3 is next.
                return [Item(label: l1, state: c), Item(label: l2, state: c),
                        Item(label: l3, state: a), Item(label: l4, state: u)]
            }
            // Step 2 active: installing tools.
            return [Item(label: l1, state: c), Item(label: l2, state: a),
                    Item(label: l3, state: u), Item(label: l4, state: u)]
        case .installingDependency, .installingInTerminal, .installing, .openProviderSite:
            // Step 2 active: installing tools / opening provider site for API key.
            return [Item(label: l1, state: c), Item(label: l2, state: a),
                    Item(label: l3, state: u), Item(label: l4, state: u)]
        case .pasteAPIKey:
            // Step 3 active: pasting the API key.
            return [Item(label: l1, state: c), Item(label: l2, state: c),
                    Item(label: l3, state: a), Item(label: l4, state: u)]
        case .previewExternalSteps, .startingSignIn, .awaitingOAuth, .awaitingUserConfirm, .awaitingExternalAuth:
            return [Item(label: l1, state: c), Item(label: l2, state: c),
                    Item(label: l3, state: a), Item(label: l4, state: u)]
        case .connected:
            return [Item(label: l1, state: c), Item(label: l2, state: c),
                    Item(label: l3, state: c), Item(label: l4, state: a)]
        case .waitingForExternalApp:
            // Pattern D (Cursor): stepper is visible, step 2 ("Installing Cursor") stays active
            // while we poll for the bundle + sign-in.
            return [Item(label: l1, state: c), Item(label: l2, state: a),
                    Item(label: l3, state: u), Item(label: l4, state: u)]
        case .skipped:
            // Skipped is transient — the VM fires the outcome callback and the
            // view is dismissed before the stepper is painted. Return empty.
            return []

        case .failed(let error):
            // Keep the stepper visible on failure so users can see which step failed.
            // Infer the failed step from the error type — avoids storing history.
            let e: S = .error
            switch error {
            case .cliInstallFailed, .homebrewInstallCancelled,
                 .homebrewNotReachable, .caskInstallFailed, .missingPrerequisite,
                 .permissionDenied:
                // Step 2 (Installing) failed
                return [Item(label: l1, state: c), Item(label: l2, state: e),
                        Item(label: l3, state: u), Item(label: l4, state: u)]
            case .oauthCancelled, .oauthFailed, .detectionTimeout,
                 .automationPermissionDenied, .appNotFound:
                // Step 3 (Signing in) failed
                return [Item(label: l1, state: c), Item(label: l2, state: c),
                        Item(label: l3, state: e), Item(label: l4, state: u)]
            default:
                // Unknown/keychain — show step 1 as error (detection phase)
                return [Item(label: l1, state: e), Item(label: l2, state: u),
                        Item(label: l3, state: u), Item(label: l4, state: u)]
            }
        }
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

    /// Polling cadence while detection / install / OAuth is in progress.
    private static let pollInterval: TimeInterval = 1.5

    // No static stuckThreshold — per-state thresholds are computed by stuckThreshold(for:).

    // MARK: - Init

    init(connector: any ProviderConnector,
         continueLabel: String = "Continue Setup",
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
        self.onOutcome = onOutcome
    }

    // MARK: - Lifecycle

    /// Call from `.onAppear`. Kicks off the detection / polling loop.
    func start() {
        guard pollingTask == nil else { return }
        pollingTask = Task { [weak self] in
            await self?.runPollingLoop()
        }
    }

    /// Call from `.onDisappear` so the polling task stops.
    func stop() {
        pollingTask?.cancel()
        pollingTask = nil
    }

    // MARK: - User actions

    /// Tap on the primary CTA — kick off whatever the connector needs (open
    /// download URL, start OAuth, run hidden install, etc.) and re-poll.
    func tappedPrimary() {
        Task { [connector] in
            await connector.performPrimaryAction()
        }
        // Force an immediate state refresh — don't wait for the next poll tick.
        Task { [weak self] in
            guard let self else { return }
            let current = await self.connector.currentStep()
            self.step = current
        }
    }

    /// Tap on the secondary cancel button.
    func tappedCancel() {
        Task { [connector] in
            await connector.cancel()
        }
    }

    /// Tap on "Continue" in the `.confirmingInstall` step.
    func tappedConfirmInstall() {
        Task { [connector] in
            await connector.confirmInstall()
        }
    }

    /// Tap on "I already have this" in the `.confirmingInstall` step.
    func tappedSkipInstall() {
        Task { [connector] in
            await connector.skipInstall()
        }
        // Immediately show detecting so the UI doesn't stay on the confirm screen.
        step = .detecting
    }

    /// Tap Continue in `.previewExternalSteps` — connector advances its internal
    /// phase (e.g. Window 3 → Window 4 → opens Terminal → Window 5).
    func tappedAdvancePreview() {
        Task { [connector] in
            await connector.advancePreview()
        }
        Task { [weak self] in
            guard let self else { return }
            let current = await self.connector.currentStep()
            self.step = current
        }
    }

    /// Back from the extension "Connecting" screen (`.awaitingExternalAuth`) →
    /// return to the install step. Cancelling resets the connector to `.none`, so
    /// `currentStep()` reports `.confirmingInstall` again (not an exit from the flow).
    func tappedBackToInstall() {
        Task { [connector, weak self] in
            await connector.cancel()
            guard let self else { return }
            let current = await self.connector.currentStep()
            self.step = current
        }
    }

    /// Tap "I'm signed in — check now" in `.awaitingExternalAuth` — kicks the
    /// polling loop awake immediately instead of waiting for the next tick.
    func tappedRecheck() {
        Task { [weak self] in
            guard let self else { return }
            let current = await self.connector.currentStep()
            self.step = current
        }
    }

    /// Step view's Back tapped on a screen that has a meaningful previous
    /// step within the connector's sub-flow (e.g. Paste API key → Get API key).
    /// Delegates to the connector to transition its phase; polling picks up
    /// the change and the UI routes to the previous screen on the next tick.
    func tappedBackOneStep() {
        Task { [connector, weak self] in
            await connector.goBackOneStep()
            guard let self else { return }
            let current = await self.connector.currentStep()
            self.step = current
        }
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
            self.step = current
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
            self.step = .detecting
            self.restartPolling()
        }
    }

    /// Tap on the recovery button when in `.failed` state.
    func tappedRecovery() {
        // Clear-failure must complete before polling resumes — otherwise the very
        // first `currentStep()` call sees stale `failedState` and bounces back to
        // `.failed` before the connector can re-detect.
        Task { [connector, weak self] in
            await connector.clearFailure()
            guard let self else { return }
            self.step = .detecting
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
        step = .connected(plan: "Demo")
    }

    // MARK: - Polling

    private func runPollingLoop() async {
        var stateEnteredAt = Date()
        var lastStep: ConnectorStep = .detecting

        while !Task.isCancelled {
            let current = await connector.currentStep()
            await MainActor.run { self.step = current }

            // Terminal states — stop polling.
            if case .connected = current { return }
            if case .failed = current { return }
            if case .skipped = current {
                // Propagate skip immediately — don't wait for a user tap.
                await MainActor.run { self.onOutcome(.skipped) }
                return
            }

            // Reset the clock whenever the state changes so slow user-driven
            // flows (OAuth in browser, reading docs) don't fire a spurious timeout.
            if current != lastStep {
                lastStep = current
                stateEnteredAt = Date()
            }

            // Stuck-detection: if the step hasn't changed in the per-state threshold
            // and we're in a waiting state, surface a timeout so the user has an
            // actionable next step.
            if Date().timeIntervalSince(stateEnteredAt) > stuckThreshold(for: current),
               isWaitingState(current) {
                await MainActor.run { self.step = .failed(.detectionTimeout) }
                return
            }

            try? await Task.sleep(nanoseconds: UInt64(Self.pollInterval * 1_000_000_000))
        }
    }

    /// Per-state stuck threshold.
    /// User-driven auth states get 10 minutes because the user is in their browser.
    /// Install/detection states get 3 minutes — they should complete automatically.
    private nonisolated func stuckThreshold(for step: ConnectorStep) -> TimeInterval {
        switch step {
        case .awaitingOAuth, .awaitingExternalAuth, .awaitingUserConfirm:
            return 600  // 10 min — user is in their browser
        case .confirmingInstall(_, _, _, _, _, _, true):
            return 600  // sign-in-framed confirm (e.g. keychain Allow Access) — user is deciding, not a stuck install
        case .installingInTerminal:
            // Backstop only — above GuidedInstallRunner.homebrewTimeout (25 min),
            // so the runner's specific message wins. A fresh Mac also downloads
            // Command Line Tools here, which can take 15+ minutes.
            return 30 * 60
        default:
            return 180  // 3 min — install/detection should be much faster
        }
    }

    private nonisolated func isWaitingState(_ step: ConnectorStep) -> Bool {
        switch step {
        case .waitingForExternalApp, .installing, .installingDependency, .installingInTerminal,
             .startingSignIn, .awaitingOAuth, .awaitingUserConfirm, .confirmingInstall,
             .awaitingExternalAuth, .openProviderSite, .pasteAPIKey:
            return true
        default:
            return false
        }
    }
}

/// A rejected API-key paste, with an id so repeats are distinguishable.
struct APIKeySubmitFailure: Equatable, Sendable {
    let id = UUID()
    let message: String
}
