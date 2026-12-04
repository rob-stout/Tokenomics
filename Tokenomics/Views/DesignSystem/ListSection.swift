import SwiftUI

/// A label above a surface card whose rows are separated by 1pt hairlines.
///
/// The hairlines start at `dividerInset` (the rows' text edge) and run to the
/// card's trailing edge, so they separate items without boxing each one in.
/// Rows draw their own padding and content; the section only owns the label,
/// the card, and the dividers.
struct ListSection<Item: Identifiable, Icon: View, RowContent: View>: View {
    /// Onboarding's lists use a small uppercase label; the uninstall window
    /// uses a sentence-case label that can carry a leading icon.
    enum LabelStyle {
        case caps
        case sentence
    }

    let label: String
    let labelStyle: LabelStyle
    let items: [Item]
    let dividerInset: CGFloat
    private let icon: Icon?
    private let row: (Item) -> RowContent

    @Environment(\.colorScheme) private var scheme

    init(
        _ label: String,
        labelStyle: LabelStyle = .caps,
        items: [Item],
        dividerInset: CGFloat,
        @ViewBuilder icon: () -> Icon,
        @ViewBuilder row: @escaping (Item) -> RowContent
    ) {
        self.label = label
        self.labelStyle = labelStyle
        self.items = items
        self.dividerInset = dividerInset
        self.icon = icon()
        self.row = row
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Spacing.s2) {
            labelView
            card
        }
    }

    @ViewBuilder
    private var labelView: some View {
        if let icon {
            HStack(spacing: Tokens.Spacing.s2) {
                icon
                labelText
            }
        } else {
            labelText
        }
    }

    @ViewBuilder
    private var labelText: some View {
        switch labelStyle {
        case .caps:
            Text(label)
                .font(Tokens.Typography.Onboarding.micro)
                .foregroundStyle(Tokens.Color.textSubtle(scheme))
                .textCase(.uppercase)
                .tracking(0.5)
        case .sentence:
            Text(label)
                .font(Tokens.Typography.Onboarding.small.weight(.medium))
                .foregroundStyle(Tokens.Color.textMuted(scheme))
        }
    }

    private var card: some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                row(item)
                if index < items.count - 1 {
                    Rectangle()
                        .fill(Tokens.Color.border(scheme))
                        .frame(height: 1)
                        .padding(.leading, dividerInset)
                }
            }
        }
        .background(Tokens.Color.surface(scheme))
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.sm)
                .strokeBorder(Tokens.Color.border(scheme), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: Tokens.Radius.sm))
    }
}

extension ListSection where Icon == Never {
    /// Text-only label (no leading icon).
    init(
        _ label: String,
        labelStyle: LabelStyle = .caps,
        items: [Item],
        dividerInset: CGFloat,
        @ViewBuilder row: @escaping (Item) -> RowContent
    ) {
        self.label = label
        self.labelStyle = labelStyle
        self.items = items
        self.dividerInset = dividerInset
        self.icon = nil
        self.row = row
    }
}
