import SwiftUI

/// Segmented tab bar for switching between providers.
/// Normal click selects a tab. Cmd+drag reorders tabs (same as macOS menu bar items).
/// At 4+ providers, inactive tabs collapse to icon-only with a native hover tooltip.
struct ProviderTabView: View {
    let providers: [ProviderId]
    @Binding var selection: ProviderId?
    var onMove: ((_ provider: ProviderId, _ toIndex: Int) -> Void)?

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.tokenomicsTextSize) private var textSize
    @State private var draggedProvider: ProviderId?
    @State private var dragStartX: CGFloat = 0
    @State private var tabFrames: [ProviderId: CGRect] = [:]

    /// Icon-only mode kicks in at 4+ providers to keep the popover compact.
    private var useIconOnly: Bool { providers.count >= 4 }

    /// Past 6 providers the row can't fit the popover width even icon-collapsed,
    /// so it becomes horizontally scrollable instead of clipping off-screen.
    private var scrolls: Bool { providers.count > 6 }

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 8)
                .fill(Color(nsColor: .quaternaryLabelColor).opacity(0.3))

            tabStrip
        }
        .coordinateSpace(name: "tabBar")
        .onPreferenceChange(TabFramePreference.self) { tabFrames = $0 }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 16)
        .padding(.top, 12)
    }

    /// The horizontal row of tabs. Below the scroll threshold the tabs fill the
    /// width evenly (unchanged). Above it, the row scrolls horizontally and
    /// auto-scrolls to keep the selected tab in view.
    @ViewBuilder
    private var tabStrip: some View {
        let row = HStack(spacing: 2) {
            ForEach(providers) { provider in
                tabItem(for: provider)
                    .id(provider)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: providers)
        .animation(.easeInOut(duration: 0.2), value: selection)
        .padding(2)

        if scrolls {
            ScrollViewReader { proxy in
                ScrollView(.horizontal, showsIndicators: false) {
                    row
                }
                .onAppear {
                    if let selection { proxy.scrollTo(selection, anchor: .center) }
                }
                .onChange(of: selection) { _, newValue in
                    guard let newValue else { return }
                    withAnimation(.easeInOut(duration: 0.2)) {
                        proxy.scrollTo(newValue, anchor: .center)
                    }
                }
            }
        } else {
            row
        }
    }

    @ViewBuilder
    private func tabItem(for provider: ProviderId) -> some View {
        let isDragging = draggedProvider == provider
        let isSelected = selection == provider
        let showLabel = !useIconOnly || isSelected

        tabContent(provider: provider, showLabel: showLabel, isSelected: isSelected)
            .contentShape(Rectangle())
            .background(isSelected ? AnyShapeStyle(Tokens.Popover.tabSelected) : AnyShapeStyle(.clear))
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .foregroundStyle(isSelected ? .primary : .secondary)
            .scaleEffect(isDragging ? 1.08 : 1.0, anchor: .center)
            .shadow(
                color: .black.opacity(isDragging ? 0.25 : 0),
                radius: isDragging ? 6 : 0,
                x: 0, y: isDragging ? 3 : 0
            )
            .zIndex(isDragging ? 1 : 0)
            .animation(.easeInOut(duration: 0.15), value: draggedProvider)
            .background(
                GeometryReader { geo in
                    Color.clear.preference(
                        key: TabFramePreference.self,
                        value: [provider: geo.frame(in: .named("tabBar"))]
                    )
                }
            )
            .help(useIconOnly && !isSelected ? provider.tabLabel : "")
            // VoiceOver: one named, selectable button per tab, also when icon-only
            // (`.help` doesn't supply a label, and a tap gesture isn't a press action).
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(provider.tabLabel)
            .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
            .accessibilityAction { selection = provider }
            .simultaneousGesture(TapGesture().onEnded {
                selection = provider
            })
            .simultaneousGesture(
                DragGesture(minimumDistance: 5, coordinateSpace: .named("tabBar"))
                    .onChanged { value in
                        guard NSEvent.modifierFlags.contains(.command) else { return }

                        if draggedProvider == nil {
                            draggedProvider = provider
                            dragStartX = value.startLocation.x
                        }

                        let currentX = value.location.x

                        let targetIndex = providers.enumerated().first { _, id in
                            guard let frame = tabFrames[id] else { return false }
                            return currentX >= frame.minX && currentX <= frame.maxX
                        }?.offset

                        guard let target = targetIndex,
                              let dragged = draggedProvider,
                              let sourceIndex = providers.firstIndex(of: dragged),
                              target != sourceIndex else { return }

                        onMove?(dragged, target)
                    }
                    .onEnded { _ in
                        draggedProvider = nil
                    }
            )
    }

    @ViewBuilder
    private func tabContent(provider: ProviderId, showLabel: Bool, isSelected: Bool) -> some View {
        let inner = HStack(spacing: showLabel ? 5 : 0) {
            providerTabIcon(for: provider, colorScheme: colorScheme)
                .resizable()
                .scaledToFit()
                .frame(width: 12 * textSize.iconScale, height: 12 * textSize.iconScale)
                .opacity(isSelected ? 0.9 : 0.5)
            if showLabel {
                Text(provider.tabLabel)
                    .lineLimit(1)
            }
        }
        .scaledFont(.caption)
        .fontWeight(.medium)
        .padding(.vertical, 6)
        .padding(.horizontal, showLabel ? 12 : 10)

        if useIconOnly && isSelected {
            inner.frame(width: 160)
        } else {
            inner.frame(maxWidth: .infinity)
        }
    }
}

private func providerTabIcon(for provider: ProviderId, colorScheme: ColorScheme) -> Image {
    let suffix = colorScheme == .dark ? "-white" : "-black"
    let name = "\(provider.iconBaseName)\(suffix)"
    if let nsImage = NSImage(named: name) {
        return Image(nsImage: nsImage)
    }
    return Image(systemName: "questionmark.square")
}

private struct TabFramePreference: PreferenceKey {
    static let defaultValue: [ProviderId: CGRect] = [:]
    static func reduce(value: inout [ProviderId: CGRect], nextValue: () -> [ProviderId: CGRect]) {
        value.merge(nextValue()) { _, new in new }
    }
}
