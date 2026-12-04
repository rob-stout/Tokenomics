import Foundation

/// Finds a command-line tool the way the onboarding connectors do: the fixed
/// install locations first, then the user's login shell, which also sees
/// version managers (nvm, mise, asdf). Without the second step a provider could
/// report "not installed" for a tool the connector just found and signed in with.
///
/// The login-shell search starts an interactive shell, which is slow and runs the
/// user's shell profile. So it only happens when `evidenceFile` exists (a sign-in
/// that tool left behind), and a miss isn't retried for a while.
actor CLILocator {
    private let fixedPath: @Sendable () -> URL?
    private let commandName: String
    private let evidenceFile: URL
    private let findInLoginShell: @Sendable (String) async -> URL?
    private let retryAfterMiss: TimeInterval

    private var shellFound: URL?
    private var lastMiss: Date?

    /// The login-shell search under way, shared by every caller that arrives while
    /// it runs. Overlapping polls each started their own interactive shell.
    private var inFlightSearch: Task<URL?, Never>?

    init(
        commandName: String,
        evidenceFile: URL,
        fixedPath: @escaping @Sendable () -> URL?,
        findInLoginShell: @escaping @Sendable (String) async -> URL? = { await LoginShell.find($0) },
        retryAfterMiss: TimeInterval = 10 * 60
    ) {
        self.commandName = commandName
        self.evidenceFile = evidenceFile
        self.fixedPath = fixedPath
        self.findInLoginShell = findInLoginShell
        self.retryAfterMiss = retryAfterMiss
    }

    func locate() async -> URL? {
        if let fixed = fixedPath() { return fixed }
        guard FileManager.default.fileExists(atPath: evidenceFile.path) else { return nil }
        if let shellFound, FileManager.default.isExecutableFile(atPath: shellFound.path) {
            return shellFound
        }
        if let lastMiss, Date().timeIntervalSince(lastMiss) < retryAfterMiss { return nil }
        if let inFlightSearch { return await inFlightSearch.value }

        let search = Task { [findInLoginShell, commandName] in await findInLoginShell(commandName) }
        inFlightSearch = search
        let found = await search.value
        inFlightSearch = nil
        shellFound = found
        lastMiss = found == nil ? Date() : nil
        return found
    }
}
