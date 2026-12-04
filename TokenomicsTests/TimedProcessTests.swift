import XCTest
@testable import Tokenomics

/// `gh auth token` and `sqlite3` run through TimedProcess so a stuck tool can't
/// hang its provider's polling (audit A7).
final class TimedProcessTests: XCTestCase {

    func testFinishingTool_returnsStatusAndOutput() async throws {
        let run = await TimedProcess.run(URL(fileURLWithPath: "/bin/echo"), arguments: ["hi"])
        let result = try XCTUnwrap(run)
        XCTAssertEqual(result.status, 0)
        XCTAssertEqual(String(data: result.output, encoding: .utf8), "hi\n")
    }

    func testToolPastTimeout_isKilledAndReturnsNil() async {
        let started = Date()
        let result = await TimedProcess.run(URL(fileURLWithPath: "/bin/sleep"), arguments: ["10"], timeout: 0.3)
        XCTAssertNil(result)
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
    }

    func testMissingTool_returnsNil() async {
        let result = await TimedProcess.run(URL(fileURLWithPath: "/nonexistent/tool"), arguments: [])
        XCTAssertNil(result)
    }
}
