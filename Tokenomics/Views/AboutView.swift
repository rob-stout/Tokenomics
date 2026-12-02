import SwiftUI

/// Identity screen — what Tokenomics is, who built it, and legal info.
/// Displayed inline within the popover, replacing the main content.
struct AboutView: View {
    let onDismiss: () -> Void

    @Environment(\.tokenomicsTextSize) private var textSize

    private var appVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
    }

    var body: some View {
        VStack(spacing: 0) {
            // Header
            HStack {
                Button(action: onDismiss) {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left")
                        Text("Back")
                    }
                    .scaledFont(.caption)
                    .padding(.vertical, 4)
                    .padding(.trailing, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(Tokens.Popover.textMuted)

                Spacer()

                Text("About")
                    .scaledFont(.headline)
                    .fontWeight(.medium)

                Spacer()

                // Invisible balance for centering
                HStack(spacing: 4) {
                    Image(systemName: "chevron.left")
                    Text("Back")
                }
                .scaledFont(.caption)
                .hidden()
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 8)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    // App identity
                    HStack(spacing: 12) {
                        Image(nsImage: NSApp.applicationIconImage)
                            .resizable()
                            .frame(width: 48 * textSize.iconScale, height: 48 * textSize.iconScale)
                            .cornerRadius(10)

                        VStack(alignment: .leading, spacing: 2) {
                            Text("Tokenomics")
                                .scaledFont(.title3)
                                .fontWeight(.semibold)
                            Text("v\(appVersion)")
                                .scaledFont(.caption)
                                .foregroundStyle(Tokens.Popover.textSubtle)
                        }
                    }

                    Divider()

                    // What it is
                    Text("A menu bar tool for developers using AI coding assistants. Glance at your rate limits without leaving your editor.")
                        .scaledFont(.caption)
                        .foregroundStyle(Tokens.Popover.textMuted)
                        .fixedSize(horizontal: false, vertical: true)

                    Divider()

                    // Built by
                    Text("Built by Rob Stout")
                        .scaledFont(.caption)
                        .fontWeight(.medium)

                    // Links
                    VStack(spacing: 0) {
                        linkRow(
                            icon: "safari",
                            label: "Get Tokenomics for Safari \u{2192}",
                            url: BrowserExtensionConnector.appStoreURL.absoluteString
                        )

                        Divider()

                        linkRow(
                            icon: "person.circle",
                            label: "Rob Stout \u{2014} Portfolio",
                            url: "https://robrstout.com"
                        )

                        Divider()

                        linkRow(
                            icon: "chevron.left.forwardslash.chevron.right",
                            label: "View Source on GitHub",
                            url: "https://github.com/rob-stout/Tokenomics"
                        )

                        Divider()

                        linkRow(
                            icon: "cup.and.saucer",
                            label: "Buy Me a Coffee",
                            url: "https://buymeacoffee.com/robstout"
                        )
                    }

                    Divider()

                    // Legal
                    sectionHeader("Legal")

                    HStack(spacing: 16) {
                        if let privacyURL = URL(string: "https://github.com/rob-stout/Tokenomics/blob/main/docs/PRIVACY.md") {
                            Link("Privacy Policy", destination: privacyURL)
                                .scaledFont(.caption)
                        }
                        if let licenseURL = URL(string: "https://github.com/rob-stout/Tokenomics/blob/main/LICENSE") {
                            Link("License", destination: licenseURL)
                                .scaledFont(.caption)
                        }
                    }

                    Text("Tokenomics is not affiliated with, endorsed by, or sponsored by any of the AI providers whose usage data it displays. All trademarks are the property of their respective owners.")
                        .scaledFont(.caption2)
                        .foregroundStyle(Tokens.Popover.textSubtle)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(16)
            }
        }
    }

    // MARK: - Components

    private func sectionHeader(_ title: String) -> some View {
        Text(title)
            .scaledFont(.subheadline)
            .fontWeight(.semibold)
    }

    private func linkRow(icon: String, label: String, url: String) -> some View {
        Button {
            if let linkURL = URL(string: url) {
                NSWorkspace.shared.open(linkURL)
            }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: icon)
                    .scaledFont(.caption)
                    .foregroundStyle(Tokens.Popover.textMuted)
                    .frame(width: 16 * textSize.iconScale, alignment: .center)

                Text(label)
                    .scaledFont(.caption)

                Spacer()

                Image(systemName: "arrow.up.right")
                    .scaledFont(.caption2)
                    .foregroundStyle(Tokens.Popover.textSubtle)
            }
            .contentShape(Rectangle())
            .padding(.vertical, 8)
        }
        .buttonStyle(.plain)
    }
}

#Preview {
    AboutView(onDismiss: {})
        .frame(width: 360)
}
