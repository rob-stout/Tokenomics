import SwiftUI

/// "Uninstall Tokenomics" window: says exactly what goes and what stays before
/// anything is deleted, so leaving feels as trustworthy as setting up.
///
/// Built from the onboarding vocabulary (brand guide v4, "Onboarding & in-app
/// patterns"): window chrome + `.winbody` inset, `h2` + `lede`, `.check-row`
/// content grouped into one surface card, and the `WindowFooter` pairing
/// "secondary left, primary right" ("Footer pairing" table).
///
/// The list is deliberately short and true on every Mac. Tokenomics' private
/// copies of the Codex/Gemini CLIs are removed too, but not listed: naming them
/// next to "Your AI tools stay" made it sound like the tools were installed twice.
struct UninstallView: View {
    var onCancel: () -> Void
    var onUninstall: () -> Void

    @Environment(\.colorScheme) private var scheme

    private static let removed: [Row] = [
        Row(title: "Tokenomics and its settings",
            detail: "The app, its widgets and your preferences"),
        Row(title: "Browser extension connection",
            detail: "The extension itself stays in your browser until you remove it there"),
        Row(title: "API keys saved in Tokenomics",
            detail: "Only the copies Tokenomics kept. Your accounts aren't affected"),
    ]

    private static let kept: [Row] = [
        Row(title: "Your AI tools",
            detail: "Claude Code, Codex, Gemini, Cursor and Copilot stay installed"),
        Row(title: "Your history, settings and logins",
            detail: "Everything those tools saved stays exactly where it is"),
    ]

    var body: some View {
        VStack(spacing: 0) {
            // Titlebar-style header — same as ConnectorView's.
            Text("Uninstall Tokenomics")
                .font(Tokens.Typography.Onboarding.windowTitle)
                .foregroundStyle(Tokens.Color.textMuted(scheme))
                .frame(maxWidth: .infinity)
                .padding(.top, Tokens.Spacing.s3)
                .padding(.bottom, Tokens.Spacing.s2)

            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: Tokens.Spacing.s2) {
                    Text("Here's what uninstalling does")
                        .font(Tokens.Typography.Onboarding.h2)
                        .foregroundStyle(Tokens.Color.text(scheme))
                    Text("Tokenomics removes only what it added. Everything else on your Mac stays as it is.")
                        .font(Tokens.Typography.Onboarding.lede)
                        .foregroundStyle(Tokens.Color.textMuted(scheme))
                        .fixedSize(horizontal: false, vertical: true)
                }

                group(label: "We'll remove", rows: Self.removed, kind: .removed)
                    .padding(.top, Tokens.Spacing.s5)

                group(label: "We'll leave alone", rows: Self.kept, kind: .kept)
                    .padding(.top, Tokens.Spacing.s5)

                WindowFooter {
                    Button("Cancel", action: onCancel)
                        .buttonStyle(.tokenSecondary)
                        .keyboardShortcut(.cancelAction)
                } trailing: {
                    // No default (Return) shortcut: a destructive action should
                    // never be one keystroke away.
                    Button("Uninstall", action: onUninstall)
                        .buttonStyle(.tokenPrimary)
                }
                .padding(.top, Tokens.Spacing.s6)
            }
            // winbody inset — guide v4 "Window chrome": 32px top, 40px sides, 28px bottom.
            .padding(.top, Tokens.Spacing.s6)
            .padding(.horizontal, 40)
            .padding(.bottom, Tokens.Spacing.s5 + 4)
        }
        .frame(width: 560)
        .fixedSize(horizontal: false, vertical: true)
        .background(Tokens.Color.bg(scheme).ignoresSafeArea())
    }

    // MARK: - Groups

    private struct Row: Hashable {
        let title: String
        let detail: String
    }

    private enum Kind { case removed, kept }

    /// Section label + one surface card holding `.check-row` content, rows split by
    /// hairlines. Grouping keeps five rows calm instead of five separate cards.
    private func group(label: String, rows: [Row], kind: Kind) -> some View {
        VStack(alignment: .leading, spacing: Tokens.Spacing.s2) {
            Text(label)
                .font(Tokens.Typography.Onboarding.small.weight(.medium))
                .foregroundStyle(Tokens.Color.textMuted(scheme))

            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element) { index, row in
                    if index > 0 {
                        Rectangle()
                            .fill(Tokens.Color.border(scheme))
                            .frame(height: 1)
                    }
                    checkRow(row, kind: kind)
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

    /// guide v4 `.check-row`: 22pt icon slot · 14pt gap · 12×16 padding ·
    /// label 14/500 text · sublabel 12 text-muted.
    private func checkRow(_ row: Row, kind: Kind) -> some View {
        HStack(alignment: .center, spacing: Tokens.Spacing.s4 - 2) {
            icon(for: kind)
                .frame(width: 22, height: 22)

            VStack(alignment: .leading, spacing: 2) {
                Text(row.title)
                    .font(Tokens.Typography.Onboarding.body.weight(.medium))
                    .foregroundStyle(Tokens.Color.text(scheme))
                Text(row.detail)
                    .font(.custom("DM Sans", size: 12))
                    .foregroundStyle(Tokens.Color.textMuted(scheme))
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: 0)
        }
        .padding(.vertical, Tokens.Spacing.s3)
        .padding(.horizontal, Tokens.Spacing.s4)
    }

    /// Removed: the `trash` symbol the guide assigns to Uninstall, muted rather than
    /// danger-red (nothing has failed). Kept: the `.ico.ok` success check.
    @ViewBuilder
    private func icon(for kind: Kind) -> some View {
        switch kind {
        case .removed:
            Image(systemName: "trash")
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(Tokens.Color.textMuted(scheme))
        case .kept:
            Image(systemName: "checkmark")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Tokens.Color.success(scheme))
        }
    }
}

// MARK: - Preview

#Preview("Uninstall — light") {
    UninstallView(onCancel: {}, onUninstall: {})
        .preferredColorScheme(.light)
}

#Preview("Uninstall — dark") {
    UninstallView(onCancel: {}, onUninstall: {})
        .preferredColorScheme(.dark)
}
