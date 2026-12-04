import XCTest
@testable import Tokenomics

/// B10: hiding every provider shows empty rings, not the red error triangle.
/// B11: the menu bar tooltip / VoiceOver label names each window by its label.
final class MenuBarLabelTextTests: XCTestCase {

    private func state(_ connection: ProviderConnectionState) -> ProviderState {
        ProviderState(connection: connection, usage: nil, error: nil, lastSynced: nil, isLoading: false)
    }

    private func window(_ label: String, _ utilization: Double) -> WindowUsage {
        WindowUsage(label: label, utilization: utilization,
                    resetsAt: Date().addingTimeInterval(3600), windowDuration: 3600)
    }

    private func snapshot(_ short: WindowUsage, _ long: WindowUsage?) -> ProviderUsageSnapshot {
        ProviderUsageSnapshot(shortWindow: short, longWindow: long, planLabel: "Pro",
                              extraUsage: nil, creditsBalance: nil)
    }

    // MARK: - B10

    func testEveryConnectedProviderHidden_isNotAnError() {
        let states: [ProviderId: ProviderState] = [.claude: state(.connected(plan: "Pro")),
                                                   .codex: state(.authExpired)]
        XCTAssertFalse(UsageViewModel.anyUnhiddenProviderHasAuth(states, hidden: [.claude, .codex]))
    }

    func testUnhiddenProviderWithAuth_counts() {
        let states: [ProviderId: ProviderState] = [.claude: state(.connected(plan: "Pro")),
                                                   .codex: state(.notInstalled)]
        XCTAssertTrue(UsageViewModel.anyUnhiddenProviderHasAuth(states, hidden: [.codex]))
    }

    // MARK: - B11

    func testTooltip_usesEachWindowsOwnLabel() {
        let copilot = snapshot(window("Chat", 40), window("Completions", 10))
        let text = UsageViewModel.menuBarTooltip(for: [(.copilot, copilot)])
        XCTAssertTrue(text.contains("Chat 40%"), text)
        XCTAssertTrue(text.contains("Completions 10%"), text)
        XCTAssertFalse(text.contains("5hr"), text)
        XCTAssertFalse(text.contains("7day"), text)
    }

    func testTooltip_singleWindowAndEmpty() {
        let gemini = snapshot(window("Tokens Today", 25), nil)
        XCTAssertEqual(UsageViewModel.menuBarTooltip(for: [(.gemini, gemini)]),
                       "\(ProviderId.gemini.displayName): 25%")
        XCTAssertEqual(UsageViewModel.menuBarTooltip(for: []), "Tokenomics")
    }
}
