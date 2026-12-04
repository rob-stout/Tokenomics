import SwiftUI

/// A step's status circle: an empty ring while pending, an accent fill with a
/// checkmark once done. Shared by the onboarding setup plan and the uninstall
/// window's check-off, so the two can't drift apart.
struct StepCheck: View {
    let done: Bool
    var size: CGFloat = 24

    @Environment(\.colorScheme) private var scheme

    var body: some View {
        ZStack {
            Circle()
                .fill(done ? Tokens.Color.accent(scheme) : Color.clear)
            Circle()
                .strokeBorder(
                    done ? Tokens.Color.accent(scheme) : Tokens.Color.borderStrong(scheme),
                    lineWidth: 1.5
                )
            if done {
                // On-accent foreground (ink900/white) — actionPrimary is the same cyan
                // as the fill in dark mode and would be invisible.
                Image(systemName: "checkmark")
                    .font(.system(size: size * 11 / 24, weight: .bold))
                    .foregroundStyle(scheme == .dark ? Tokens.Color.ink900 : Tokens.Color.white)
            }
        }
        .frame(width: size, height: size)
    }
}

// MARK: - Preview

#Preview("StepCheck — light") {
    HStack(spacing: 16) {
        StepCheck(done: false)
        StepCheck(done: true)
    }
    .padding(40)
    .background(Tokens.DynamicColor.bg)
    .preferredColorScheme(.light)
}

#Preview("StepCheck — dark") {
    HStack(spacing: 16) {
        StepCheck(done: false)
        StepCheck(done: true)
    }
    .padding(40)
    .background(Tokens.DynamicColor.bg)
    .preferredColorScheme(.dark)
}
