import SwiftUI

/// Vertical gaps between the blocks. The default is the onboarding
/// mockup's done state (`docs/guided-onboarding-mockup.html`). A screen
/// that has drifted from the mockup passes its own values instead of
/// changing the shared default.
struct ResultSpacing: Equatable {
    var checkBottom: CGFloat = 20
    var ledeTop: CGFloat = 12
    var actionsTop: CGFloat = Tokens.Spacing.s6
    var footnoteTop: CGFloat = 20
}

/// A finished-flow screen: done check, h1, lede lines, an action stack and a
/// small footnote, all centered. Shared by onboarding's "connected" state and
/// the uninstall window's "done" state.
struct ResultState<Actions: View>: View {
    let title: String
    /// One entry per lede paragraph.
    let ledeLines: [String]
    let footnote: LocalizedStringKey
    let spacing: ResultSpacing
    private let actions: Actions

    @Environment(\.colorScheme) private var scheme

    init(
        title: String,
        ledeLines: [String],
        footnote: LocalizedStringKey,
        spacing: ResultSpacing = ResultSpacing(),
        @ViewBuilder actions: () -> Actions
    ) {
        self.title = title
        self.ledeLines = ledeLines
        self.footnote = footnote
        self.spacing = spacing
        self.actions = actions()
    }

    var body: some View {
        VStack(spacing: 0) {
            DoneCheck()
                .padding(.bottom, spacing.checkBottom)

            Text(verbatim: title)
                .font(Tokens.Typography.Onboarding.h1)
                .foregroundStyle(Tokens.Color.text(scheme))
                .multilineTextAlignment(.center)

            ForEach(Array(ledeLines.enumerated()), id: \.offset) { _, line in
                Text(verbatim: line)
                    .font(Tokens.Typography.Onboarding.lede)
                    .foregroundStyle(Tokens.Color.textMuted(scheme))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, spacing.ledeTop)
            }

            actions
                .padding(.top, spacing.actionsTop)

            Text(footnote)
                .font(Tokens.Typography.Onboarding.small)
                .foregroundStyle(Tokens.Color.textSubtle(scheme))
                .multilineTextAlignment(.center)
                .padding(.top, spacing.footnoteTop)
        }
        .frame(maxWidth: .infinity)
    }
}
