import SwiftUI
import UniformTypeIdentifiers

/// Settings › AI Connections.
///
/// "In your menu bar" lists the services on and set up, in the user's order (drag to
/// reorder; it's the popover's tab order). "More services" holds the rest, grouped by kind.
/// Rows stay to a name and one status line; everything else (connect, sign in, plan,
/// "Get the extension") sits on the service's own page behind its arrow. With Group by
/// company on, a company with two pools is one row with a page listing its pools.
///
/// Connect / Re-connect / Sign In open the guided onboarding window pre-routed to that
/// provider, so users get the full step-by-step flow without ever seeing a Terminal window.
struct AIConnectionsView: View {
    @Bindable var viewModel: UsageViewModel
    @State private var geminiPlan: GeminiPlan = SettingsService.geminiPlan ?? .free
    /// Disables the Allow Access button while the macOS dialog is up.
    @State private var isRequestingKeychainAccess = false
    /// Last "Allow Access" tap ended without access; cleared when the state moves on.
    @State private var didKeychainAttemptFail = false
    /// Read once per appearance (a small file read), so a web pool with no reading can
    /// say whether the extension or a site sign-in is what's missing.
    @State private var extensionConnected = false
    @State private var route: Route = .list
    /// The row being dragged in "In your menu bar".
    @State private var dragging: AIConnectionsLayout.Item?
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.tokenomicsTextSize) private var textSize
    @Environment(\.openWindow) private var openWindow

    private enum Route: Equatable {
        case list
        case provider(ProviderId)
        case company(BrandId)
    }

    private var grouped: Bool { FeatureFlags.brandAggregation }

    var body: some View {
        ScrollView {
            Group {
                switch route {
                case .list: listPage
                case .provider(let id): providerPage(id)
                case .company(let brand): companyPage(brand)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 16)
        }
        .task { extensionConnected = ProviderRequirement.isBrowserExtensionConnected() }
    }

    // MARK: - List page

    private var listPage: some View {
        let sections = AIConnectionsLayout.sections(
            order: viewModel.orderedProviders,
            inMenuBar: Set(viewModel.visibleProviders),
            grouped: grouped
        )
        return VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                backButton("Settings") { viewModel.showAIConnections = false }
                Text("AI Connections")
                    .scaledFont(.headline)
                    .fontWeight(.semibold)
                    .padding(.top, 12)
                Text("Drag to reorder. Turn a service on to add it to the menu bar.")
                    .scaledFont(.caption)
                    .foregroundStyle(Tokens.Popover.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: 14) {
                keyLabel("puzzlepiece.extension", "Browser extension")
                keyLabel("laptopcomputer", "On this Mac")
            }

            if !sections.inMenuBar.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    sectionHeading("In your menu bar")
                    card {
                        ForEach(Array(sections.inMenuBar.enumerated()), id: \.element) { index, item in
                            itemRow(item, isLast: index == sections.inMenuBar.count - 1, draggable: true)
                        }
                    }
                }
            }

            if !sections.more.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    sectionHeading("More services")
                    ForEach(sections.more, id: \.kind) { group in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(group.kind.title)
                                .scaledFont(.caption)
                                .fontWeight(.semibold)
                                .foregroundStyle(Tokens.Popover.textMuted)
                                .padding(.leading, 4)
                            card {
                                ForEach(Array(group.items.enumerated()), id: \.element) { index, item in
                                    itemRow(item, isLast: index == group.items.count - 1, draggable: false)
                                }
                            }
                        }
                    }
                }
                // Clear space from the list above, so the two don't read as one.
                .padding(.top, sections.inMenuBar.isEmpty ? 0 : 20)
            }

            helpLink
        }
    }

    /// One service or company row: icon, name, one status line, switch, arrow to its page.
    private func itemRow(_ item: AIConnectionsLayout.Item, isLast: Bool, draggable: Bool) -> some View {
        let row = rowContent(item)
        let content = HStack(spacing: 10) {
            if draggable {
                Image(systemName: "line.3.horizontal")
                    .font(.system(size: 10 * textSize.iconScale))
                    .foregroundStyle(Tokens.Popover.textSubtle)
                    .accessibilityHidden(true)
            }
            providerIcon(for: row.iconPool)
                .resizable()
                .scaledToFit()
                .frame(width: 22 * textSize.iconScale, height: 22 * textSize.iconScale)
                .opacity(row.isOn ? 1 : 0.45)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title)
                    .scaledFont(.body)
                    .fontWeight(.medium)
                    .foregroundStyle(row.isOn ? Tokens.Popover.text : Tokens.Popover.textMuted)
                statusLine(symbols: row.symbols, text: row.status, needsAttention: row.needsAttention)
            }
            Spacer(minLength: 8)
            if case .pool(let id) = item, needsFix(id) {
                fixControl(for: id)
            } else {
                Toggle("", isOn: row.binding)
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                    .labelsHidden()
                    .accessibilityLabel("Show \(row.title)")
            }
            Image(systemName: "chevron.right")
                .font(.system(size: 10 * textSize.iconScale, weight: .semibold))
                .foregroundStyle(Tokens.Popover.textSubtle)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
        .onTapGesture { open(item) }
        .accessibilityAddTraits(.isButton)
        .overlay(alignment: .bottom) {
            if !isLast { rowSeparator }
        }

        return Group {
            if draggable {
                content
                    .opacity(dragging == item ? 0.4 : 1)
                    .onDrag {
                        dragging = item
                        return NSItemProvider(object: dragKey(item) as NSString)
                    }
                    .onDrop(of: [UTType.text], delegate: ReorderDropDelegate(
                        target: item, dragging: $dragging, move: move
                    ))
            } else {
                content
            }
        }
    }

    private struct RowContent {
        let title: String
        let iconPool: ProviderId
        let status: String
        let symbols: [String]
        let needsAttention: Bool
        let isOn: Bool
        let binding: Binding<Bool>
    }

    private func rowContent(_ item: AIConnectionsLayout.Item) -> RowContent {
        switch item {
        case .pool(let id):
            let connection = connection(id)
            return RowContent(
                title: id.poolLabel,
                iconPool: id,
                status: poolStatus(id),
                symbols: [id.sourceSymbol],
                needsAttention: !connection.isConnected && !viewModel.isHidden(id),
                isOn: !viewModel.isHidden(id),
                binding: visibilityBinding(for: id)
            )
        case .company(let brand):
            let status = AIConnectionsLayout.companyStatus(
                brand,
                connections: viewModel.providerStates.mapValues(\.connection),
                hidden: viewModel.hiddenProviders,
                extensionConnected: extensionConnected
            )
            // With a problem, only that pool's icon, so it's clear which side needs it.
            let symbols = status.problemPool.map { [$0.sourceSymbol] }
                ?? brand.orderedPools.map(\.sourceSymbol).uniqued()
            return RowContent(
                title: AIConnectionsLayout.companyTitle(brand),
                iconPool: brand.primaryPool,
                status: status.text,
                symbols: symbols,
                needsAttention: status.problemPool != nil,
                isOn: companyIsOn(brand),
                binding: companyBinding(for: brand)
            )
        }
    }

    // MARK: - Service page

    private func providerPage(_ id: ProviderId) -> some View {
        let connection = connection(id)
        let requirement = id.unmetRequirement(connection: connection, extensionConnected: extensionConnected)
        // From a company row, Back returns to the company's page.
        let parent: Route = grouped && id.brand.isMultiPool ? .company(id.brand) : .list
        return VStack(alignment: .leading, spacing: 16) {
            backButton(parent == .list ? "AI Connections" : AIConnectionsLayout.companyTitle(id.brand)) {
                route = parent
            }
            pageTitle(id.poolLabel, iconPool: id, source: id)

            if let requirement {
                requirementCard(requirement, for: id)
            }

            card {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Status")
                            .scaledFont(.body)
                        Spacer()
                        Text(poolStatus(id))
                            .scaledFont(.callout)
                            .foregroundStyle(connection.isConnected ? AnyShapeStyle(Color.green) : AnyShapeStyle(Tokens.Popover.textMuted))
                            .multilineTextAlignment(.trailing)
                    }
                    if requirement == nil, !connection.isConnected {
                        HStack {
                            Spacer()
                            notConnectedControl(for: id, connection: connection)
                        }
                    }
                    if id == .gemini && connection.isConnected {
                        geminiPlanPicker
                    }
                    if connection.isConnected, id.usesAPIKeyAuth || id == .copilot {
                        HStack {
                            Spacer()
                            disconnectButton(for: id)
                        }
                    }
                }
                .padding(12)
            }
            // @State outlives state changes, so a past denial note must not linger once
            // the connection moves on (e.g. Claude Code re-logged in, or access granted).
            .onChange(of: connection) { _, _ in didKeychainAttemptFail = false }

            // No switch until it can be read: the fix above comes first.
            if !needsFix(id) {
                card {
                    showRow("Show in menu bar", detail: nil, isOn: visibilityBinding(for: id))
                }
            }
        }
    }

    // MARK: - Company page

    private func companyPage(_ brand: BrandId) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            backButton("AI Connections") { route = .list }
            pageTitle(AIConnectionsLayout.companyTitle(brand), iconPool: brand.primaryPool, source: nil)

            card {
                showRow(
                    "Show in menu bar",
                    detail: "One \(brand.displayName) tab with both below.",
                    isOn: companyBinding(for: brand)
                )
            }

            VStack(alignment: .leading, spacing: 8) {
                sectionHeading("Usage pools")
                card {
                    ForEach(Array(brand.orderedPools.enumerated()), id: \.element) { index, pool in
                        poolRow(pool, isLast: index == brand.orderedPools.count - 1)
                    }
                }
                Button {
                    // The setting lives on the Settings page.
                    viewModel.showAIConnections = false
                } label: {
                    (Text("Shown in one tab because ")
                        + Text("Group by company").foregroundColor(Tokens.Color.brand600)
                        + Text(" is on."))
                        .scaledFont(.caption)
                        .foregroundStyle(Tokens.Popover.textMuted)
                        .multilineTextAlignment(.leading)
                }
                .buttonStyle(.plain)
                .padding(.leading, 4)
            }
        }
    }

    /// A pool on its company's page: its own switch (or, until it can be read, its fix)
    /// and the arrow to its page.
    private func poolRow(_ pool: ProviderId, isLast: Bool) -> some View {
        let connection = connection(pool)
        let isOn = !viewModel.isHidden(pool)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                providerIcon(for: pool)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 22 * textSize.iconScale, height: 22 * textSize.iconScale)
                    .opacity(isOn ? 1 : 0.45)
                VStack(alignment: .leading, spacing: 2) {
                    Text(pool.poolLabel)
                        .scaledFont(.body)
                        .fontWeight(.medium)
                        .foregroundStyle(isOn ? Tokens.Popover.text : Tokens.Popover.textMuted)
                    statusLine(
                        symbols: [pool.sourceSymbol],
                        text: poolStatus(pool),
                        needsAttention: isOn && !connection.isConnected
                    )
                }
                Spacer(minLength: 8)
                if needsFix(pool) {
                    fixControl(for: pool)
                } else {
                    Toggle("", isOn: visibilityBinding(for: pool))
                        .toggleStyle(.switch)
                        .controlSize(.mini)
                        .labelsHidden()
                        .accessibilityLabel("Show \(pool.poolLabel)")
                }
                Image(systemName: "chevron.right")
                    .font(.system(size: 10 * textSize.iconScale, weight: .semibold))
                    .foregroundStyle(Tokens.Popover.textSubtle)
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
            .onTapGesture { route = .provider(pool) }
            .accessibilityAddTraits(.isButton)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .overlay(alignment: .bottom) {
            if !isLast { rowSeparator }
        }
    }

    // MARK: - Pieces

    private func requirementCard(_ requirement: ProviderRequirement, for id: ProviderId) -> some View {
        card {
            VStack(alignment: .leading, spacing: 6) {
                Text(requirement.phrase)
                    .scaledFont(.body)
                    .fontWeight(.semibold)
                Text(requirement.whyLine(for: id))
                    .scaledFont(.callout)
                    .foregroundStyle(Tokens.Popover.textMuted)
                    .fixedSize(horizontal: false, vertical: true)
                smallActionButton("\(requirement.linkTitle) →") { requirement.open() }
                    .padding(.top, 4)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
        }
    }

    private func pageTitle(_ title: String, iconPool: ProviderId, source: ProviderId?) -> some View {
        HStack(spacing: 10) {
            providerIcon(for: iconPool)
                .resizable()
                .scaledToFit()
                .frame(width: 26 * textSize.iconScale, height: 26 * textSize.iconScale)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .scaledFont(.headline)
                    .fontWeight(.semibold)
                if let source {
                    statusLine(
                        symbols: [source.sourceSymbol],
                        text: source.sourceSymbol == "puzzlepiece.extension" ? "Browser extension" : "On this Mac",
                        needsAttention: false
                    )
                }
            }
        }
        .padding(.top, 8)
    }

    private func showRow(_ title: String, detail: String?, isOn: Binding<Bool>) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).scaledFont(.body)
                if let detail {
                    Text(detail)
                        .scaledFont(.caption)
                        .foregroundStyle(Tokens.Popover.textMuted)
                }
            }
            Spacer()
            Toggle("", isOn: isOn)
                .toggleStyle(.switch)
                .controlSize(.mini)
                .labelsHidden()
                .accessibilityLabel(title)
        }
        .padding(12)
    }

    private func statusLine(symbols: [String], text: String, needsAttention: Bool) -> some View {
        HStack(spacing: 4) {
            ForEach(symbols, id: \.self) { symbol in
                Image(systemName: symbol)
                    .font(.system(size: 9 * textSize.iconScale))
                    .accessibilityHidden(true)
            }
            Text(text)
                .scaledFont(.caption)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .foregroundStyle(needsAttention ? Tokens.Popover.text : Tokens.Popover.textMuted)
    }

    private func keyLabel(_ symbol: String, _ text: String) -> some View {
        HStack(spacing: 4) {
            Image(systemName: symbol)
                .font(.system(size: 9 * textSize.iconScale))
                .accessibilityHidden(true)
            Text(text).scaledFont(.caption)
        }
        .foregroundStyle(Tokens.Popover.textMuted)
    }

    private func sectionHeading(_ title: String) -> some View {
        Text(title)
            .scaledFont(.callout)
            .fontWeight(.semibold)
            .padding(.leading, 4)
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(spacing: 0, content: content)
            .background(Tokens.Popover.controlFill.opacity(0.5))
            .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    private var rowSeparator: some View {
        Rectangle()
            .fill(Color(nsColor: .separatorColor))
            .frame(height: 0.5)
            .padding(.leading, 12)
    }

    private func backButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: "chevron.left")
                Text(title)
            }
            .scaledFont(.caption)
            .padding(.vertical, 4)
            .padding(.trailing, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(Tokens.Popover.textMuted)
    }

    /// Quiet way into the guided walk-through, for anyone here to add a provider.
    private var helpLink: some View {
        HStack(spacing: Tokens.Spacing.s1 + 2) {
            Text("Need help connecting a provider?")
                .scaledFont(.caption)
                .foregroundStyle(Tokens.Popover.textMuted)
            Button {
                openWindow(id: "onboarding")
            } label: {
                Text("Open the guided setup →")
                    .scaledFont(.caption)
                    .fontWeight(.medium)
                    .foregroundStyle(Tokens.Color.brand600)
            }
            .buttonStyle(.plain)
        }
        .padding(.top, 4)
        .padding(.leading, 4)
    }

    private var geminiPlanPicker: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 2) {
                ForEach(GeminiPlan.allCases, id: \.self) { plan in
                    let isActive = geminiPlan == plan
                    Button(action: {
                        geminiPlan = plan
                        SettingsService.geminiPlan = plan
                        viewModel.refresh()
                    }) {
                        Text(plan.displayLabel)
                            .scaledFont(.caption2)
                            .fontWeight(.medium)
                            .padding(.vertical, 4)
                            .padding(.horizontal, 8)
                            .frame(maxWidth: .infinity)
                            .contentShape(Rectangle())
                            .background(isActive ? AnyShapeStyle(Tokens.Popover.tabSelected) : AnyShapeStyle(.clear))
                            .clipShape(RoundedRectangle(cornerRadius: 5))
                            .foregroundStyle(isActive ? .primary : .secondary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(2)
            .background(Color(nsColor: .quaternaryLabelColor).opacity(0.3))
            .clipShape(RoundedRectangle(cornerRadius: 7))

            Text(GeminiPlan.personalAccountNotice)
                .scaledFont(.caption2)
                .foregroundStyle(.tertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: - Fix in place of the switch

    /// True while a pool can't be read and there's something to do about it. Its switch
    /// gives way to the fix: a switch means "this works, choose whether to see it";
    /// no switch means "this can't work yet, and here's why".
    private func needsFix(_ id: ProviderId) -> Bool {
        let connection = connection(id)
        if id.unmetRequirement(connection: connection, extensionConnected: extensionConnected) != nil { return true }
        if !id.hasAPI { return true }
        switch connection {
        case .notInstalled, .installedNoAuth, .authExpired, .needsKeychainAccess: return true
        case .connected, .unavailable: return false
        }
    }

    @ViewBuilder
    private func fixControl(for id: ProviderId) -> some View {
        let connection = connection(id)
        if let requirement = id.unmetRequirement(connection: connection, extensionConnected: extensionConnected) {
            smallActionButton("\(requirement.linkTitle) →") { requirement.open() }
        } else {
            notConnectedControl(for: id, connection: connection)
        }
    }

    // MARK: - Not-connected control

    @ViewBuilder
    private func notConnectedControl(for provider: ProviderId, connection: ProviderConnectionState) -> some View {
        if !provider.hasAPI {
            Text("Coming Soon")
                .scaledFont(.caption2)
                .foregroundStyle(Tokens.Popover.textSubtle)
        } else {
            // All connectable providers open the guided onboarding window pre-routed
            // to that provider's flow (CLI, API key, and OAuth alike).
            switch connection {
            case .notInstalled:
                smallActionButton("Connect") {
                    OnboardingTarget.shared.preselected = provider
                    openWindow(id: "onboarding")
                }
            case .installedNoAuth:
                smallActionButton("Sign In") {
                    OnboardingTarget.shared.preselected = provider
                    openWindow(id: "onboarding")
                }
            case .authExpired:
                smallActionButton("Reconnect") {
                    OnboardingTarget.shared.preselected = provider
                    openWindow(id: "onboarding")
                }
            case .needsKeychainAccess:
                // Interactive keychain read runs only from this tap, never from polling.
                smallActionButton(isRequestingKeychainAccess ? "Waiting…" : "Allow Access") {
                    guard !isRequestingKeychainAccess else { return }
                    isRequestingKeychainAccess = true
                    didKeychainAttemptFail = false
                    Task {
                        await viewModel.requestClaudeKeychainAccess()
                        // Only a genuine denial (still needs access) earns the note.
                        if case .needsKeychainAccess = viewModel.providerStates[.claude]?.connection {
                            didKeychainAttemptFail = true
                        }
                        isRequestingKeychainAccess = false
                    }
                }
                .disabled(isRequestingKeychainAccess)
            default:
                EmptyView()
            }
        }
    }

    // MARK: - Disconnect Button

    @ViewBuilder
    private func disconnectButton(for provider: ProviderId) -> some View {
        // Only API-key providers and Copilot PAT are disconnectable.
        // CLI providers (Claude, Codex, Gemini, Cursor) auth via filesystem — no disconnect.
        // The view model deletes the credential and re-checks the provider at
        // once, so a Copilot connected only by a saved token drops right away
        // instead of on the next poll.
        if provider.usesAPIKeyAuth || provider == .copilot {
            smallActionButton("Disconnect") {
                Task { await viewModel.disconnect(provider) }
            }
        }
    }

    // MARK: - State helpers

    private func connection(_ id: ProviderId) -> ProviderConnectionState {
        viewModel.providerStates[id]?.connection ?? .notInstalled
    }

    private func poolStatus(_ id: ProviderId) -> String {
        if didKeychainAttemptFail, case .needsKeychainAccess = connection(id) {
            return "macOS didn't allow access. Try again."
        }
        return AIConnectionsLayout.poolStatus(id, connection: connection(id), extensionConnected: extensionConnected)
    }

    private func open(_ item: AIConnectionsLayout.Item) {
        switch item {
        case .pool(let id): route = .provider(id)
        case .company(let brand): route = .company(brand)
        }
    }

    private func companyIsOn(_ brand: BrandId) -> Bool {
        brand.orderedPools.contains { !viewModel.isHidden($0) }
    }

    /// The company switch shows or hides the whole tab: every pool follows it.
    private func companyBinding(for brand: BrandId) -> Binding<Bool> {
        Binding(
            get: { companyIsOn(brand) },
            set: { isOn in
                for pool in brand.orderedPools where viewModel.isHidden(pool) == isOn {
                    viewModel.toggleVisibility(for: pool)
                }
            }
        )
    }

    private func visibilityBinding(for provider: ProviderId) -> Binding<Bool> {
        Binding(
            get: { !viewModel.isHidden(provider) },
            set: { isVisible in
                if isVisible == viewModel.isHidden(provider) {
                    viewModel.toggleVisibility(for: provider)
                }
            }
        )
    }

    // MARK: - Reordering

    private func dragKey(_ item: AIConnectionsLayout.Item) -> String {
        switch item {
        case .pool(let id): return id.rawValue
        case .company(let brand): return brand.rawValue
        }
    }

    /// Moves `item` to `target`'s place in the menu bar. With Group by company on the
    /// menu bar is one tab per company, so a whole company moves; otherwise one pool.
    private func move(_ item: AIConnectionsLayout.Item, to target: AIConnectionsLayout.Item) {
        if grouped {
            guard let index = viewModel.enabledBrands.firstIndex(of: target.brand) else { return }
            viewModel.moveBrand(item.brand, toIndex: index)
        } else if case .pool(let id) = item, case .pool(let targetId) = target,
                  let index = viewModel.visibleProviders.firstIndex(of: targetId) {
            viewModel.moveProvider(id, toIndex: index)
        }
    }

    private struct ReorderDropDelegate: DropDelegate {
        let target: AIConnectionsLayout.Item
        @Binding var dragging: AIConnectionsLayout.Item?
        let move: (AIConnectionsLayout.Item, AIConnectionsLayout.Item) -> Void

        func dropEntered(info: DropInfo) {
            guard let dragging, dragging != target else { return }
            withAnimation(.easeInOut(duration: 0.15)) { move(dragging, target) }
        }

        func dropUpdated(info: DropInfo) -> DropProposal? { DropProposal(operation: .move) }

        func performDrop(info: DropInfo) -> Bool {
            dragging = nil
            return true
        }
    }

    // MARK: - Shared Helpers

    private func smallActionButton(_ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .scaledFont(.caption)
                .foregroundStyle(Tokens.Popover.text)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(Tokens.Popover.controlFill)
                .clipShape(RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
    }

    private func providerIcon(for provider: ProviderId) -> Image {
        let suffix = colorScheme == .dark ? "-white" : "-black"
        let name = "\(provider.iconBaseName)\(suffix)"
        if let nsImage = NSImage(named: name) {
            return Image(nsImage: nsImage)
        }
        return Image(systemName: "sparkles")
    }
}

private extension Array where Element: Hashable {
    /// The elements in order, each once.
    func uniqued() -> [Element] {
        var seen = Set<Element>()
        return filter { seen.insert($0).inserted }
    }
}
