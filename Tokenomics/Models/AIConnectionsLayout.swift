import Foundation

/// What Settings › AI Connections shows, worked out without any UI so it can be tested.
///
/// Two sections:
/// - "In your menu bar": the services that are on and set up (exactly the popover's tabs),
///   in the user's order, so dragging here reorders the menu bar.
/// - "More services": everything else (turned off, or not set up yet), grouped by kind so
///   a service is quick to find and turn on.
///
/// With Group by company on, a company with two pools (ChatGPT & Codex, Gemini, Grok) is one
/// row, like its one tab; the pools live on the company's own page.
enum AIConnectionsLayout {

    /// One row in the list.
    enum Item: Hashable, Sendable {
        case pool(ProviderId)
        case company(BrandId)

        var brand: BrandId {
            switch self {
            case .pool(let id): return id.brand
            case .company(let brand): return brand
            }
        }

        var kind: ServiceKind {
            switch self {
            case .pool(let id): return id.category.kind
            case .company(let brand): return brand.category.kind
            }
        }
    }

    struct Sections: Equatable, Sendable {
        var inMenuBar: [Item]
        var more: [KindGroup]
    }

    struct KindGroup: Equatable, Sendable {
        let kind: ServiceKind
        let items: [Item]
    }

    /// - Parameters:
    ///   - order: every pool in the user's order (`orderedProviders`).
    ///   - inMenuBar: the pools that are on and set up (`visibleProviders`).
    ///   - grouped: Group by company.
    static func sections(order: [ProviderId], inMenuBar: Set<ProviderId>, grouped: Bool) -> Sections {
        var top: [Item] = []
        var rest: [Item] = []
        if grouped {
            var seen = Set<BrandId>()
            for id in order where !seen.contains(id.brand) {
                let brand = id.brand
                seen.insert(brand)
                let item: Item = brand.isMultiPool ? .company(brand) : .pool(id)
                // A company is in the menu bar when any of its pools is; its other pool is
                // on the company page, not down in More services.
                if brand.pools.contains(where: inMenuBar.contains) {
                    top.append(item)
                } else {
                    rest.append(item)
                }
            }
        } else {
            top = order.filter(inMenuBar.contains).map(Item.pool)
            rest = order.filter { !inMenuBar.contains($0) }.map(Item.pool)
        }
        let more = ServiceKind.allCases.compactMap { kind -> KindGroup? in
            let items = rest.filter { $0.kind == kind }
            return items.isEmpty ? nil : KindGroup(kind: kind, items: items)
        }
        return Sections(inMenuBar: top, more: more)
    }

    // MARK: - Company rows

    /// Row title: the products people know, not the company ("ChatGPT & Codex", not OpenAI).
    static func companyTitle(_ brand: BrandId) -> String {
        switch brand {
        case .openai: return "ChatGPT & Codex"
        default: return brand.displayName
        }
    }

    /// A pool's name inside its company's status line ("Gemini needs the browser extension").
    static func shortName(_ id: ProviderId) -> String {
        switch id {
        case .codex: return "Codex"
        case .geminiConsumer: return "Gemini"
        default: return id.poolLabel
        }
    }

    /// The company row's status line. When a pool that's on needs something, it names that
    /// pool (and the row shows only that pool's source icon); otherwise "2 connected · Plus".
    struct CompanyStatus: Equatable, Sendable {
        let text: String
        /// The pool the line is about; nil when every pool that's on is fine.
        let problemPool: ProviderId?
    }

    static func companyStatus(
        _ brand: BrandId,
        connections: [ProviderId: ProviderConnectionState],
        hidden: Set<ProviderId>,
        extensionConnected: Bool
    ) -> CompanyStatus {
        let pools = brand.orderedPools.filter { !hidden.contains($0) }
        guard !pools.isEmpty else { return CompanyStatus(text: "Off", problemPool: nil) }
        for pool in pools {
            let connection = connections[pool] ?? .notInstalled
            if let text = problemText(pool, connection: connection, extensionConnected: extensionConnected) {
                return CompanyStatus(text: text, problemPool: pool)
            }
        }
        let plan = pools.lazy.compactMap { pool -> String? in
            if case .connected(let plan) = connections[pool], !plan.isEmpty { return plan }
            return nil
        }.first
        let count = "\(pools.count) connected"
        return CompanyStatus(text: plan.map { "\(count) · \($0)" } ?? count, problemPool: nil)
    }

    /// What a pool that's on but not working needs, as a line naming it; nil when it's fine.
    static func problemText(_ pool: ProviderId, connection: ProviderConnectionState, extensionConnected: Bool) -> String? {
        let name = shortName(pool)
        if let requirement = pool.unmetRequirement(connection: connection, extensionConnected: extensionConnected) {
            // "Needs the browser extension" → "Gemini needs the browser extension".
            return "\(name) \(requirement.phrase.prefix(1).lowercased())\(requirement.phrase.dropFirst())"
        }
        switch connection {
        case .connected: return nil
        case .notInstalled: return "\(name) isn't set up"
        case .installedNoAuth: return "\(name) isn't signed in"
        case .authExpired: return "\(name) needs signing in again"
        case .needsKeychainAccess: return "\(name) needs keychain access"
        case .unavailable(let reason): return "\(name): \(reason)"
        }
    }

    /// One service's status line: "Connected · Max", the requirement, or what's wrong.
    static func poolStatus(_ pool: ProviderId, connection: ProviderConnectionState, extensionConnected: Bool) -> String {
        if case .connected(let plan) = connection {
            return plan.isEmpty ? "Connected" : "Connected · \(plan)"
        }
        if let requirement = pool.unmetRequirement(connection: connection, extensionConnected: extensionConnected) {
            return requirement.phrase
        }
        return connection.statusText
    }
}

/// How "More services" groups what's off, so a service is quick to find.
enum ServiceKind: CaseIterable, Sendable {
    case platforms
    case codingTools
    case imageVideo
    case musicVoice
    case searchAssistants

    var title: String {
        switch self {
        case .platforms: return "Platforms"
        case .codingTools: return "Coding tools"
        case .imageVideo: return "Image & video"
        case .musicVoice: return "Music & voice"
        case .searchAssistants: return "Search & assistants"
        }
    }
}

extension ProviderId.ProviderCategory {
    var kind: ServiceKind {
        switch self {
        case .platforms: return .platforms
        case .codingTools: return .codingTools
        case .imageGeneration, .videoGeneration: return .imageVideo
        case .musicAudioVoice: return .musicVoice
        case .aiAssistants: return .searchAssistants
        }
    }
}

extension ProviderId {
    /// Where this service is read, as the AI Connections source icon: the browser extension
    /// (puzzle piece) or this Mac (laptop). Pools that need the extension count as browser.
    var sourceSymbol: String {
        requirement == .browserExtension ? "puzzlepiece.extension" : "laptopcomputer"
    }
}
