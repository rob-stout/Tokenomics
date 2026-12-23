import XCTest
@testable import Tokenomics

/// "Say what's needed": one phrase, one why-line, one link per requirement, shown the
/// same way on every surface (AI Connections, popover, chooser, setup plan).
final class ProviderRequirementTests: XCTestCase {

    private let webPools: [ProviderId] = [
        .chatgpt, .geminiConsumer, .midjourney, .grok, .perplexity, .leonardo, .suno, .udio, .elevenlabs,
    ]

    func testEveryPoolHasTheRightRequirement() {
        for id in ProviderId.allCases {
            let expected: ProviderRequirement?
            if webPools.contains(id) { expected = .browserExtension }
            else if id == .grokBot { expected = .cursor }
            else { expected = nil }
            XCTAssertEqual(id.requirement, expected, "\(id.rawValue)")
        }
    }

    func testTheWordingIsOneSetOfPhrases() {
        XCTAssertEqual(ProviderRequirement.browserExtension.phrase, "Needs the browser extension")
        XCTAssertEqual(ProviderRequirement.browserExtension.linkTitle, "Get the extension")
        XCTAssertEqual(ProviderRequirement.browserExtension.whyLine(for: .chatgpt),
                       "ChatGPT usage is read in your browser, where you're signed in.")
        XCTAssertEqual(ProviderRequirement.cursor.phrase, "Needs Cursor")
        XCTAssertEqual(ProviderRequirement.cursor.linkTitle, "Get Cursor")
        XCTAssertEqual(ProviderRequirement.cursor.whyLine(for: .grokBot),
                       "Grok Bot is billed through Cursor, so Tokenomics reads it with your Cursor sign-in.")
    }

    /// A web pool with no reading never reads "Not installed": nothing is missing from the Mac.
    func testWebPoolsSayTheExtensionNotNotInstalled() {
        for id in webPools {
            let requirement = id.unmetRequirement(connection: .notInstalled, extensionConnected: false)
            XCTAssertEqual(requirement?.phrase, "Needs the browser extension", "\(id.rawValue)")
            // Extension live but no reading: a site sign-in is what's missing, not the extension.
            XCTAssertNil(id.unmetRequirement(connection: .notInstalled, extensionConnected: true), "\(id.rawValue)")
            XCTAssertNil(id.unmetRequirement(connection: .connected(plan: ""), extensionConnected: false), "\(id.rawValue)")
        }
    }

    func testGrokBotNeedsCursorOnlyWhenCursorIsMissingOrSignedOut() {
        XCTAssertEqual(ProviderId.grokBot.unmetRequirement(connection: .notInstalled, extensionConnected: false), .cursor)
        XCTAssertEqual(ProviderId.grokBot.unmetRequirement(connection: .installedNoAuth, extensionConnected: true), .cursor)
        XCTAssertNil(ProviderId.grokBot.unmetRequirement(connection: .unavailable(reason: GrokBotProvider.noPlanReason),
                                                         extensionConnected: false))
        XCTAssertNil(ProviderId.grokBot.unmetRequirement(connection: .connected(plan: "Free"), extensionConnected: false))
    }

    func testNativePoolsNeedNothing() {
        for id in [ProviderId.claude, .codex, .gemini, .copilot, .cursor, .stableDiffusion, .runway] {
            XCTAssertNil(id.unmetRequirement(connection: .notInstalled, extensionConnected: false), "\(id.rawValue)")
        }
    }

    @MainActor
    func testLinksGoToTheRightPlace() {
        let edge = ProviderRequirement.browserExtension
            .destinationURL(detector: StubBundleIDBrowserDetector(bundleID: "com.microsoft.edgemac"))
        XCTAssertEqual(edge, BrowserExtensionConnector.destinationURL(for: .edge))
        let chrome = ProviderRequirement.browserExtension
            .destinationURL(detector: StubBundleIDBrowserDetector(bundleID: "com.google.Chrome"))
        XCTAssertEqual(chrome, BrowserExtensionConnector.destinationURL(for: .other))
        XCTAssertEqual(ProviderRequirement.cursor.destinationURL().absoluteString, "https://cursor.com/download")
    }

    // MARK: - Onboarding

    /// Grok, Perplexity and Leonardo were selectable but had no row to pick them from.
    func testEverySelectableProviderHasARow() {
        let rows = Set(MultiSelectStep.rowProviderIds)
        XCTAssertTrue(rows.isSuperset(of: [.grok, .perplexity, .leonardo]))
        XCTAssertEqual(rows, MultiSelectStep.selectableProviderIds)
    }

    func testPickingGrokAddsAGrokBotStepNextToTheExtension() throws {
        let plan = PlanBuilder.build(selection: [.grok], detection: [:])
        let extensionStep = try XCTUnwrap(plan.steps.first { $0.launchTarget == .chatgpt })
        XCTAssertTrue(extensionStep.covers?.contains("Grok (via grok.com)") ?? false)
        let grokBotStep = try XCTUnwrap(plan.steps.first { $0.launchTarget == .grokBot })
        XCTAssertEqual(grokBotStep.title, "Grok Bot needs Cursor")
        XCTAssertEqual(grokBotStep.description, ProviderRequirement.cursor.whyLine(for: .grokBot))
    }

    func testGrokBotConnectorIsFramedAroundGrokBot() {
        let connector = CursorConnector(provider: GrokBotProvider(), for: .grokBot)
        XCTAssertEqual(connector.id, .grokBot)
        XCTAssertEqual(connector.flowDisplayName, "Grok Bot")
        XCTAssertEqual(connector.successTitle, "Grok Bot is connected.")
        XCTAssertEqual(CursorConnector().flowDisplayName, "Cursor")
    }

    // MARK: - Grok Bot plan

    func testNoGrokBotPlanIsNotASignInProblem() throws {
        let noPlan = try JSONDecoder().decode(SandUsageStatus.self, from: Data(#"{"cursorPlanName":"Free"}"#.utf8))
        XCTAssertEqual(GrokBotProvider.connectionState(for: noPlan), .unavailable(reason: "No Grok Bot plan on this Cursor account"))
        let plan = try JSONDecoder().decode(SandUsageStatus.self, from: Data(
            #"{"nextResetTimestampUtc":"2026-12-30T16:10:15Z","cursorPlanName":"Free"}"#.utf8))
        XCTAssertEqual(GrokBotProvider.connectionState(for: plan), .connected(plan: "Free"))
    }
}
