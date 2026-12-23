import Foundation
import AppKit
import os

/// Guided-mode connector for Cursor.
///
/// Flow (Pattern D — "download an app, sign into it, wait for both"):
///   1. `currentStep()` checks for the Cursor.app bundle via NSWorkspace.
///   2. If not found + `.none` phase → `.needsAction`.
///   3. `performPrimaryAction()` from `.needsAction` → `.confirmingInstall`.
///   4. User taps "Open cursor.com" → `confirmInstall()` opens the browser
///      and transitions to `.waitingForBundle`.
///   5. Polling loop re-calls `currentStep()` every 1.5s. When the Cursor
///      bundle is detected AND the auth file exists, the flow is done.
///
/// Cursor is unique: Tokenomics does not manage the install. We hand off
/// to cursor.com and poll for two signals — the app bundle *and* the user's
/// sign-in (the JWT only appears in Cursor's local config after first launch).
///
/// A second, shorter path handles the common case where Cursor is already
/// installed but the user is signed out (`.installedNoAuth` on first
/// detection): rather than reusing the install framing above — which used to
/// send users to cursor.com's downloads page even though nothing needs
/// downloading — this shows a sign-in-framed confirm screen that opens the
/// already-installed app, then polls for sign-in only.
actor CursorConnector: ProviderConnector {
    /// `.cursor`, or `.grokBot`: Grok Bot is read with Cursor's sign-in, so it connects
    /// through the same steps, framed around Grok Bot (title, why-line, success).
    nonisolated let id: ProviderId
    nonisolated let pipelineKind: ConnectorPipelineKind = .multiStep

    private static let log = Logger(subsystem: "com.robstout.tokenomics", category: "CursorConnector")
    private static let downloadURL = URL(string: "https://cursor.com/downloads")!

    private let provider: any UsageProvider

    // MARK: - Internal state machine

    private enum ActivePhase {
        /// No action in progress — detect from scratch.
        case none
        /// Showing the "Install Cursor" confirm screen before opening cursor.com.
        case confirmingInstall
        /// Browser is open; polling for the app bundle + sign-in to appear.
        case waitingForBundle
        /// Cursor is already installed but signed out — showing the "Sign in
        /// to Cursor" confirm screen before opening the installed app.
        case confirmingSignIn
        /// Cursor app was opened (or was already installed); polling for
        /// sign-in only — the bundle is already confirmed present.
        case waitingForSignIn
    }

    private var activePhase: ActivePhase = .none

    /// When set, `currentStep()` returns `.failed` until the user taps recovery.
    private var failedState: ConnectorError?

    /// Bumped on cancel / retry. Checks and app launches can take a while; one
    /// that finishes after the user left must not move the flow on.
    private var flowGeneration = 0

    // MARK: - Init

    /// `provider` is any `UsageProvider` so tests can control what the checks see.
    init(provider: any UsageProvider = CursorProvider(), for id: ProviderId = .cursor) {
        self.provider = provider
        self.id = id
    }

    /// The why-line Grok Bot's screens lead with; nothing extra for Cursor itself.
    private nonisolated var grokBotLead: String {
        id == .grokBot
            ? ProviderRequirement.cursor.whyLine(for: .grokBot) + " Sign in to Cursor with the account Grok Bot uses. "
            : ""
    }

    // MARK: - ProviderConnector

    nonisolated var stepperLabels: (step1: String, step2: String, step3: String, step4: String) {
        ("Checking tools", "Installing Cursor", "Signing in", "Connection check")
    }

    func currentStep() async -> ConnectorStep {
        if let failedState { return .failed(failedState) }
        // A poll can be mid-check when the user cancels; what it then learns
        // belongs to the flow they left.
        let generation = flowGeneration

        switch activePhase {
        case .confirmingInstall:
            return installConfirmStep

        case .waitingForBundle:
            // Peek at provider — Cursor may have just been installed and signed in.
            let state = await provider.checkConnection()
            guard generation == flowGeneration else { return .detecting }
            switch state {
            case .connected(let plan):
                activePhase = .none
                return .connected(plan: plan)
            case .installedNoAuth:
                // The bundle appeared while auth is still missing. The user is
                // presumably already looking at Cursor (first launch commonly
                // prompts sign-in itself) — skip re-confirming and go straight
                // to the sign-in wait rather than staying on "waiting to
                // install" forever.
                activePhase = .waitingForSignIn
                return signInWaitStep
            default:
                return .waitingForExternalApp
            }

        case .confirmingSignIn:
            return signInConfirmStep

        case .waitingForSignIn:
            let state = await provider.checkConnection()
            guard generation == flowGeneration else { return .detecting }
            if case .connected(let plan) = state {
                activePhase = .none
                return .connected(plan: plan)
            }
            return signInWaitStep

        case .none:
            break
        }

        // No active phase — delegate to provider.
        let state = await provider.checkConnection()
        guard generation == flowGeneration else { return .detecting }
        switch state {
        case .connected(let plan):
            return .connected(plan: plan)
        case .notInstalled:
            return .needsAction
        case .installedNoAuth:
            // App bundle is present but sign-in hasn't completed. Surface the
            // sign-in confirm screen — installing is not the missing step here.
            activePhase = .confirmingSignIn
            return signInConfirmStep
        case .authExpired, .needsKeychainAccess:
            return .needsAction
        case .unavailable(let reason):
            return .failed(.unknown(reason))
        }
    }

    func performPrimaryAction() async {
        switch activePhase {
        case .waitingForBundle, .waitingForSignIn:
            // "Check now" — just re-detect; polling loop handles it.
            return
        case .none:
            // Transition to confirm screen before opening the browser.
            activePhase = .confirmingInstall
        default:
            return
        }
    }

    func confirmInstall() async {
        let generation = flowGeneration
        switch activePhase {
        case .confirmingInstall:
            // Open cursor.com in the default browser.
            await openOnMain(Self.downloadURL)
            guard generation == flowGeneration else { return }
            activePhase = .waitingForBundle
        case .confirmingSignIn:
            // Cursor is already installed — launch it directly rather than
            // sending the user to the downloads page. If it won't open, say so
            // instead of waiting for a sign-in inside an app that isn't on screen.
            let opened = await openCursorApp()
            // Launching can take seconds; if the user left meanwhile, stay where they went.
            guard generation == flowGeneration else { return }
            if opened {
                activePhase = .waitingForSignIn
            } else {
                activePhase = .none
                failedState = .appNotFound(bundleId: CursorProvider.bundleIdentifier)
            }
        default:
            return
        }
    }

    /// "Already installed Cursor? Check now" / "I've signed in — check now".
    /// Answers the question the link asks instead of re-showing the same screen.
    func skipInstall() async {
        let generation = flowGeneration
        let skippedFrom = activePhase
        let state = await provider.checkConnection()
        // A Back or Cancel during the check means the answer is for a screen that's gone.
        guard generation == flowGeneration else { return }
        switch (skippedFrom, state) {
        case (_, .connected):
            activePhase = .none
        case (.confirmingInstall, .notInstalled):
            activePhase = .none
            failedState = .prerequisiteNotFound("Cursor")
        case (.confirmingSignIn, _), (.confirmingInstall, _):
            // Installed but no sign-in yet: wait for it on a screen that says so.
            activePhase = .waitingForSignIn
        default:
            break
        }
    }

    func cancel() async {
        flowGeneration += 1
        activePhase = .none
        failedState = nil
    }

    func clearFailure() async {
        flowGeneration += 1
        // "Install Cursor" after a failed "Already installed?" goes back to the
        // install screen it came from, not to the generic Connect button.
        if case .prerequisiteNotFound = failedState {
            activePhase = .confirmingInstall
        } else {
            activePhase = .none
        }
        failedState = nil
    }

    // MARK: - Step copy

    private nonisolated var installConfirmStep: ConnectorStep { .confirmingInstall(
        title: "Install Cursor",
        body: grokBotLead + "Cursor is a separate Mac app. Once it's installed and you've signed in to it once, Tokenomics will pick up your usage automatically.",
        commandPreview: "https://cursor.com/downloads",
        footnote: "cursor.com/downloads is Cursor's official download page. We're just opening it for you — same place you'd land if you searched \"Cursor download.\"",
        skipLabel: "Already installed Cursor? Check now"
    ) }

    private nonisolated var signInConfirmStep: ConnectorStep { .confirmingInstall(
        title: "Sign in to Cursor",
        body: id == .grokBot
            ? ProviderRequirement.cursor.whyLine(for: .grokBot) + " Sign in to Cursor with the account Grok Bot uses."
            : "Cursor is already installed — you just need to sign in inside the app once. Tokenomics will pick up your usage automatically after that.",
        commandPreview: nil,
        footnote: "We'll open the Cursor app for you. Look for its sign-in screen — nothing else to install.",
        skipLabel: "I've signed in — check now",
        primaryLabel: "Open Cursor",
        // Installing is already done here — highlight step 3 ("Signing in")
        // on the stepper instead of step 2 ("Installing Cursor").
        signInFramed: true
    ) }

    private nonisolated var signInWaitStep: ConnectorStep { .awaitingExternalAuth(
        headline: "Waiting for you to sign in to Cursor",
        body: "Sign in inside the Cursor app — we'll detect it automatically.",
        // Overrides AwaitExternalAuthView's Claude-specific default copy
        // ("Watching ~/.claude…") and hides its Terminal illustration —
        // Cursor's sign-in happens inside the app's own window, not a shell.
        caption: "Watching for Cursor's sign-in — sign in inside the Cursor app and we'll pick it up.",
        showsTerminalArt: false
    ) }

    // MARK: - Helpers

    @MainActor
    private func openOnMain(_ url: URL) {
        NSWorkspace.shared.open(url)
    }

    /// Launches the installed Cursor app via Launch Services. Falls back to
    /// the standard /Applications path if Launch Services doesn't resolve
    /// the bundle ID for some reason (e.g. a stale LS database).
    @MainActor
    private func openCursorApp() async -> Bool {
        let bundleURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: CursorProvider.bundleIdentifier)
            ?? URL(fileURLWithPath: "/Applications/Cursor.app")
        do {
            try await NSWorkspace.shared.openApplication(at: bundleURL, configuration: NSWorkspace.OpenConfiguration())
            return true
        } catch {
            Self.log.error("Failed to open Cursor.app: \(error.localizedDescription, privacy: .public)")
            return false
        }
    }
}
