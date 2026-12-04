import SwiftUI

/// The muted, centered title that onboarding repeats inside its window,
/// under the native title bar.
struct WindowTitle: View {
    let text: String

    @Environment(\.colorScheme) private var scheme

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(Tokens.Typography.Onboarding.windowTitle)
            .foregroundStyle(Tokens.Color.textMuted(scheme))
    }
}
