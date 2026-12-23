import AppKit
import Foundation

/// Something outside the Mac app a pool needs before Tokenomics can read it, said the
/// same way on every surface: one short phrase ("Needs the browser extension"), one
/// why-line where there's room, and one link to get it. Every surface reads the copy
/// and the destination from here, so they can't drift apart.
enum ProviderRequirement: Equatable, Sendable {
    /// Web pools: read by the Tokenomics browser extension in the signed-in browser.
    case browserExtension
    /// Grok Bot: billed through Cursor, read with the Cursor app's sign-in.
    case cursor

    /// Status line on rows ("Needs the browser extension").
    var phrase: String {
        switch self {
        case .browserExtension: return "Needs the browser extension"
        case .cursor: return "Needs Cursor"
        }
    }

    /// Link / button title.
    var linkTitle: String {
        switch self {
        case .browserExtension: return "Get the extension"
        case .cursor: return "Get Cursor"
        }
    }

    /// One short line on why, for surfaces with room (popover empty state, onboarding).
    func whyLine(for provider: ProviderId) -> String {
        switch self {
        case .browserExtension:
            return "\(provider.poolLabel) usage is read in your browser, where you're signed in."
        case .cursor:
            return "Grok Bot is billed through Cursor, so Tokenomics reads it with your Cursor sign-in."
        }
    }

    static let cursorDownloadURL = URL(string: "https://cursor.com/download")!

    /// Where the link goes. The extension goes to the store for the default browser,
    /// the same choice the setup flow makes (`BrowserExtensionConnector`).
    @MainActor
    func destinationURL(detector: any DefaultBrowserDetector = WorkspaceDefaultBrowserDetector()) -> URL {
        switch self {
        case .browserExtension:
            let kind = BrowserExtensionConnector.browserKind(forBundleID: detector.defaultBrowserBundleID())
            return BrowserExtensionConnector.destinationURL(for: kind)
        case .cursor:
            return Self.cursorDownloadURL
        }
    }

    @MainActor
    func open() {
        NSWorkspace.shared.open(destinationURL())
    }

    /// Whether the browser extension has checked in recently (its heartbeat file is fresh).
    /// A web pool with no reading but a live extension needs a site sign-in, not the extension.
    static func isBrowserExtensionConnected() -> Bool {
        WebCompanionService.readStateFromAppGroup()?.isFresh() ?? false
    }
}

extension ProviderId {
    /// What this pool needs outside the Mac app, if anything.
    var requirement: ProviderRequirement? {
        switch self {
        case .chatgpt, .geminiConsumer, .midjourney, .grok, .perplexity, .leonardo, .suno, .udio,
             // ElevenLabs reads through the extension unless an API key is saved; with
             // neither, the extension is the way in (setup routes it there too).
             .elevenlabs:
            return .browserExtension
        case .grokBot:
            return .cursor
        case .claude, .codex, .gemini, .copilot, .cursor, .stableDiffusion, .runway:
            return nil
        }
    }

    /// The requirement to show for this connection state, or nil when it's met (or
    /// doesn't apply). Pure, so the rule is testable.
    ///
    /// - Web pools: only while the extension isn't connected. With the extension live
    ///   but no reading, the missing piece is a sign-in on the site, not the extension.
    /// - Grok Bot: while Cursor is missing or signed out. A Cursor account with no Grok
    ///   Bot plan is a different problem (`.unavailable`), not a missing Cursor.
    func unmetRequirement(connection: ProviderConnectionState, extensionConnected: Bool) -> ProviderRequirement? {
        guard let requirement, !connection.isConnected else { return nil }
        switch requirement {
        case .browserExtension:
            return extensionConnected ? nil : requirement
        case .cursor:
            switch connection {
            case .notInstalled, .installedNoAuth: return requirement
            default: return nil
            }
        }
    }
}
