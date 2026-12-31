import SwiftUI

/// Shown when no provider is connected — walks the user to the Providers screen
/// where they can install a CLI, paste a token, or enter an API key.
struct LoginView: View {
    var viewModel: UsageViewModel

    @Environment(\.colorScheme) private var scheme
    @Environment(\.tokenomicsColorMode) private var colorMode

    var body: some View {
        VStack(spacing: 12) {
            Image(nsImage: MenuBarRingsRenderer.image(
                fiveHourFraction: 0,
                sevenDayFraction: 0,
                fiveHourPace: 0,
                sevenDayPace: 0,
                colors: .init(isDark: scheme == .dark, isFullColor: colorMode == .full)
            ))
            .scaleEffect(2.0)
            .frame(width: 44, height: 44)

            Text("Track your AI usage limits.")
                .scaledFont(.subheadline)
                .foregroundStyle(Tokens.Popover.textMuted)
                .multilineTextAlignment(.center)

            // Hard break keeps the two lines about the same length.
            Text("Connect a provider to start tracking.\nMost use an API key or CLI sign-in.")
                .scaledFont(.caption)
                .foregroundStyle(Tokens.Popover.textSubtle)
                .multilineTextAlignment(.center)
                // The popover proposes a fixed width; without this the line truncates instead of wrapping.
                .fixedSize(horizontal: false, vertical: true)

            Button("Connect a Provider") {
                viewModel.showAIConnections = true
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.regular)

            if let setupURL = URL(string: "https://trytokenomics.com/setup") {
                Link("View setup guide →", destination: setupURL)
                    .scaledFont(.caption)
                    .foregroundStyle(Tokens.Popover.textMuted)
            }
        }
        .padding()
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Track your AI usage limits. Connect a provider to start tracking.")
    }
}
