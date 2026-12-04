import XCTest
@testable import Tokenomics

/// A failed connection check must not sign a provider out unless the provider said
/// the credential is bad (audit A1), and a key swapped mid-request is retried with
/// the stored key (connector/poll gap, round 3).
final class ConnectionVerdictTests: XCTestCase {

    // MARK: - Shared rule

    func testTransientErrors_stayConnected() {
        let transient: [Error] = [
            URLError(.notConnectedToInternet),
            URLError(.timedOut),
            AppError.rateLimited(retryAfter: 60),
            AppError.httpError(statusCode: 503),
            AppError.networkUnavailable,
            AppError.decodingFailed(underlying: URLError(.cannotParseResponse))
        ]
        for error in transient {
            XCTAssertEqual(ConnectionVerdict.state(after: error, cachedPlan: "Pro"), .connected(plan: "Pro"),
                           "\(error) must not change the connection")
        }
    }

    func testRejectedCredential_isAuthExpired() {
        XCTAssertEqual(ConnectionVerdict.state(after: AppError.tokenExpired, cachedPlan: "Pro"), .authExpired)
    }

    func testCopilot_noEntitlement_isNotSignedIn_butOfflineIsConnected() {
        XCTAssertEqual(CopilotProvider.connectionState(after: AppError.notAuthenticated), .installedNoAuth)
        XCTAssertEqual(CopilotProvider.connectionState(after: AppError.httpError(statusCode: 404)), .installedNoAuth)
        XCTAssertEqual(CopilotProvider.connectionState(after: AppError.tokenExpired), .authExpired)
        XCTAssertTrue(CopilotProvider.connectionState(after: URLError(.notConnectedToInternet)).isConnected)
    }

    // MARK: - Providers

    func testElevenLabs_networkError_staysConnected() async {
        let provider = ElevenLabsProvider(
            apiKeyReader: { "key" }, bridgeSnapshotReader: { nil },
            subscriptionFetcher: { _ in throw URLError(.notConnectedToInternet) })
        let state = await provider.checkConnection()
        XCTAssertTrue(state.isConnected)
    }

    func testElevenLabs_401_isAuthExpired() async {
        let provider = ElevenLabsProvider(
            apiKeyReader: { "key" }, bridgeSnapshotReader: { nil },
            subscriptionFetcher: { _ in throw AppError.tokenExpired })
        let state = await provider.checkConnection()
        XCTAssertEqual(state, .authExpired)
    }

    func testRunway_networkError_staysConnected_401_isAuthExpired() async {
        let offline = RunwayProvider(apiKeyReader: { "key" },
                                     organizationFetcher: { _ in throw URLError(.timedOut) })
        let offlineState = await offline.checkConnection()
        XCTAssertEqual(offlineState, .connected(plan: "API"))

        let revoked = RunwayProvider(apiKeyReader: { "key" },
                                     organizationFetcher: { _ in throw AppError.tokenExpired })
        let revokedState = await revoked.checkConnection()
        XCTAssertEqual(revokedState, .authExpired)
    }

    func testStability_serverError_staysConnected_401_isAuthExpired() async {
        let down = StableDiffusionProvider(apiKeyReader: { "key" },
                                           balanceFetcher: { _ in throw AppError.httpError(statusCode: 502) })
        let downState = await down.checkConnection()
        XCTAssertTrue(downState.isConnected)

        let revoked = StableDiffusionProvider(apiKeyReader: { "key" },
                                              balanceFetcher: { _ in throw AppError.tokenExpired })
        let revokedState = await revoked.checkConnection()
        XCTAssertEqual(revokedState, .authExpired)
    }

    // MARK: - Connector / poll gap

    /// A poll that read a pasted (bad) key gets a 401; by then the connector has put the
    /// working key back. The poll must retry with the stored key, not report it revoked.
    func testRunway_401ForKeySwappedMidRequest_retriesWithStoredKey() async throws {
        let reads = Counter()
        let provider = RunwayProvider(
            apiKeyReader: { reads.next() == 0 ? "bad-pasted-key" : "working-key" },
            organizationFetcher: { key in
                guard key == "working-key" else { throw AppError.tokenExpired }
                return try RunwayProvider.decodeOrganization(Data(#"{"creditBalance":500}"#.utf8))
            })
        let state = await provider.checkConnection()
        XCTAssertEqual(state, .connected(plan: "API"))
    }

    func testRunway_401ForStoredKey_staysRejected() async {
        let provider = RunwayProvider(apiKeyReader: { "revoked" },
                                      organizationFetcher: { _ in throw AppError.tokenExpired })
        do {
            _ = try await provider.fetchUsage()
            XCTFail("a revoked key must throw")
        } catch {
            XCTAssertTrue((error as? AppError)?.isTokenExpired == true)
        }
    }
}

/// Thread-safe call counter for `@Sendable` test closures.
final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    func next() -> Int {
        lock.lock(); defer { lock.unlock() }
        defer { value += 1 }
        return value
    }
}
