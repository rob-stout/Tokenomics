import SwiftUI

/// Title row at the top of an onboarding window: centered title, with an
/// optional "‹ Back" at the leading edge.
///
/// The row is the same height with or without the Back button. A hidden copy of
/// the button is laid out when there isn't one, so the stepper below doesn't
/// jump when you move between steps that show Back here and steps that own
/// their own Back in the footer.
struct OnboardingWindowHeader: View {
    let title: String
    /// Nil hides the button but keeps its space.
    var onBack: (() -> Void)? = nil

    @Environment(\.colorScheme) private var scheme

    var body: some View {
        // Title centered on the whole window; Back layered on the leading edge, so
        // the title never shifts to make room for it.
        ZStack(alignment: .leading) {
            WindowTitle(title)
                .frame(maxWidth: .infinity)

            if let onBack {
                Button(action: onBack) { backLabel }
                    .buttonStyle(.plain)
            } else {
                backLabel.hidden()
            }
        }
        .padding(.horizontal, Tokens.Spacing.s4)
        .padding(.top, Tokens.Spacing.s3)
        .padding(.bottom, Tokens.Spacing.s2)
    }

    private var backLabel: some View {
        HStack(spacing: Tokens.Spacing.s1) {
            Image(systemName: "chevron.left")
            Text("Back")
        }
        .font(Tokens.Typography.Onboarding.small.weight(.medium))
        .foregroundStyle(Tokens.Color.textMuted(scheme))
        .padding(.vertical, Tokens.Spacing.s1)
        .padding(.trailing, Tokens.Spacing.s2)
        .contentShape(Rectangle())
    }
}
