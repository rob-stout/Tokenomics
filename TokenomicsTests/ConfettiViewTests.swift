import XCTest
@testable import Tokenomics

/// B1: the confetti's wait loop must end when its view goes away. Nothing
/// advances the simulation then, so a loop that ignored cancellation spun a
/// CPU core until the app quit.
@MainActor
final class ConfettiViewTests: XCTestCase {

    func testWaitUntilFinished_returnsWhenCancelled() async {
        let simulation = ConfettiSimulation()
        XCTAssertFalse(simulation.isFinished)

        let task = Task { @MainActor in
            await ConfettiView.waitUntilFinished(simulation, pollInterval: .milliseconds(20))
        }
        try? await Task.sleep(for: .milliseconds(60))
        task.cancel()

        let ended = expectation(description: "wait loop ends after cancel")
        Task { @MainActor in
            await task.value
            ended.fulfill()
        }
        await fulfillment(of: [ended], timeout: 1)
        XCTAssertFalse(simulation.isFinished, "the loop ended because of the cancel, not the simulation")
    }
}
