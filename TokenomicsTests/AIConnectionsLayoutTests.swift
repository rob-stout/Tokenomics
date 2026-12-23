import XCTest
@testable import Tokenomics

final class AIConnectionsLayoutTests: XCTestCase {
    private typealias L = AIConnectionsLayout

    private let order: [ProviderId] = [
        .claude, .chatgpt, .codex, .gemini, .geminiConsumer, .cursor, .copilot,
        .midjourney, .leonardo, .suno, .udio, .grok, .grokBot, .perplexity,
        .elevenlabs, .runway, .stableDiffusion,
    ]

    func testUngroupedTopIsTheMenuBarInOrderAndTheRestGoesByKind() {
        let sections = L.sections(order: order, inMenuBar: [.cursor, .claude, .grok], grouped: false)
        XCTAssertEqual(sections.inMenuBar, [.pool(.claude), .pool(.cursor), .pool(.grok)])
        let kinds = sections.more.map(\.kind)
        XCTAssertEqual(kinds, [.platforms, .codingTools, .imageVideo, .musicVoice, .searchAssistants])
        let coding = sections.more.first { $0.kind == .codingTools }?.items
        XCTAssertEqual(coding, [.pool(.codex), .pool(.gemini), .pool(.copilot)])
        let search = sections.more.first { $0.kind == .searchAssistants }?.items
        XCTAssertEqual(search, [.pool(.grokBot), .pool(.perplexity)])
        // Nothing shows twice.
        let all = sections.inMenuBar + sections.more.flatMap(\.items)
        XCTAssertEqual(all.count, order.count)
    }

    func testGroupedCompanyIsOneRowAndItsOffPoolStaysOnItsPage() {
        // Gemini CLI is in the menu bar, the Gemini app isn't: one "Gemini" row up top, and
        // the app doesn't also show down in More services.
        let sections = L.sections(order: order, inMenuBar: [.claude, .gemini, .grok, .grokBot], grouped: true)
        XCTAssertEqual(sections.inMenuBar, [.pool(.claude), .company(.google), .company(.grok)])
        let more = sections.more.flatMap(\.items)
        XCTAssertTrue(more.contains(.company(.openai)))
        XCTAssertFalse(more.contains(.pool(.geminiConsumer)))
        XCTAssertFalse(more.contains(.company(.google)))
        XCTAssertEqual(sections.more.first { $0.kind == .platforms }?.items, [.company(.openai), .pool(.stableDiffusion)])
    }

    func testTurningAServiceBackOnPutsItWhereItWas() {
        // Visibility never touches the order, so re-enabling lands in the old slot.
        let before = L.sections(order: order, inMenuBar: [.claude, .cursor, .grok], grouped: false)
        XCTAssertEqual(before.inMenuBar, [.pool(.claude), .pool(.cursor), .pool(.grok)])
        let after = L.sections(order: order, inMenuBar: [.claude, .cursor, .grok, .midjourney], grouped: false)
        XCTAssertEqual(after.inMenuBar, [.pool(.claude), .pool(.cursor), .pool(.midjourney), .pool(.grok)])
    }

    func testCompanyTitlesUseProductNames() {
        XCTAssertEqual(L.companyTitle(.openai), "ChatGPT & Codex")
        XCTAssertEqual(L.companyTitle(.google), "Gemini")
        XCTAssertEqual(L.companyTitle(.grok), "Grok")
    }

    func testCompanyStatusNamesThePoolThatNeedsSomething() {
        let status = L.companyStatus(
            .google,
            connections: [.gemini: .connected(plan: ""), .geminiConsumer: .notInstalled],
            hidden: [],
            extensionConnected: false
        )
        XCTAssertEqual(status, L.CompanyStatus(text: "Gemini needs the browser extension", problemPool: .geminiConsumer))

        let grok = L.companyStatus(
            .grok,
            connections: [.grok: .connected(plan: "Free"), .grokBot: .notInstalled],
            hidden: [],
            extensionConnected: true
        )
        XCTAssertEqual(grok, L.CompanyStatus(text: "Grok Bot needs Cursor", problemPool: .grokBot))
    }

    func testCompanyStatusCountsConnectedPoolsWithThePlan() {
        let status = L.companyStatus(
            .openai,
            connections: [.chatgpt: .connected(plan: "Plus"), .codex: .connected(plan: "")],
            hidden: [],
            extensionConnected: true
        )
        XCTAssertEqual(status, L.CompanyStatus(text: "2 connected · Plus", problemPool: nil))
    }

    func testAHiddenPoolIsNotAProblemAndNotCounted() {
        let status = L.companyStatus(
            .google,
            connections: [.gemini: .connected(plan: ""), .geminiConsumer: .notInstalled],
            hidden: [.geminiConsumer],
            extensionConnected: false
        )
        XCTAssertEqual(status, L.CompanyStatus(text: "1 connected", problemPool: nil))
        XCTAssertEqual(
            L.companyStatus(.google, connections: [:], hidden: [.gemini, .geminiConsumer], extensionConnected: false).text,
            "Off"
        )
    }

    func testPoolStatusLines() {
        XCTAssertEqual(L.poolStatus(.claude, connection: .connected(plan: "Max"), extensionConnected: false), "Connected · Max")
        XCTAssertEqual(L.poolStatus(.cursor, connection: .connected(plan: ""), extensionConnected: false), "Connected")
        XCTAssertEqual(L.poolStatus(.midjourney, connection: .notInstalled, extensionConnected: false), "Needs the browser extension")
    }

    func testSourceIcons() {
        XCTAssertEqual(ProviderId.chatgpt.sourceSymbol, "puzzlepiece.extension")
        XCTAssertEqual(ProviderId.elevenlabs.sourceSymbol, "puzzlepiece.extension")
        XCTAssertEqual(ProviderId.codex.sourceSymbol, "laptopcomputer")
        XCTAssertEqual(ProviderId.grokBot.sourceSymbol, "laptopcomputer")
        XCTAssertEqual(ProviderId.runway.sourceSymbol, "laptopcomputer")
    }
}
