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
    enum Phase: Equatable {
        case confirming
        case working
        /// `appTrashed` is false when macOS refused to move the app (e.g. it was
        /// run from a read-only disk image), so the person must drag it themselves.
        case done(appTrashed: Bool)
    }

    var phase: Phase = .confirming
    var onCancel: () -> Void
    var onUninstall: () -> Void
    var onDone: () -> Void = {}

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
                // Matches the 28pt below the footer buttons, so the window's top and
                // bottom edges have the same breathing room.
                .padding(.top, Tokens.Spacing.s5 + 4)
                .padding(.bottom, Tokens.Spacing.s2)

            // The done state is drawn over the (hidden) confirmation so the window
            // keeps its size instead of jumping shorter.
            ZStack {
                confirmation
                    .opacity(isDone ? 0 : 1)
                    .allowsHitTesting(!isDone)
                if case .done(let appTrashed) = phase {
                    doneState(appTrashed: appTrashed)
                }
            }
        }
        .frame(width: 560)
        .fixedSize(horizontal: false, vertical: true)
        .background(Tokens.Color.bg(scheme).ignoresSafeArea())
    }

    private var isDone: Bool {
        if case .done = phase { return true }
        return false
    }

    private var confirmation: some View {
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
                .disabled(phase == .working)
                .padding(.top, Tokens.Spacing.s6)
            }
            // winbody inset — guide v4 "Window chrome": 32px top, 40px sides, 28px bottom.
            .padding(.top, Tokens.Spacing.s6)
            .padding(.horizontal, 40)
            .padding(.bottom, Tokens.Spacing.s5 + 4)
    }

    // MARK: - Done

    /// Same layout as onboarding's connected state (`ConnectorView.connectedState`):
    /// done check, h1, lede, one button, small footnote.
    private func doneState(appTrashed: Bool) -> some View {
        VStack(spacing: 0) {
            ZStack {
                Circle()
                    .fill(Tokens.Color.success(scheme).opacity(0.16))
                Image(systemName: "checkmark")
                    .font(.system(size: 32, weight: .semibold))
                    .foregroundStyle(Tokens.Color.success(scheme))
            }
            .frame(width: 64, height: 64)
            .successPop()
            .padding(.bottom, Tokens.Spacing.s4 + 2) // 18pt

            Text(appTrashed ? "Tokenomics is uninstalled." : "Almost done.")
                .font(Tokens.Typography.Onboarding.h1)
                .foregroundStyle(Tokens.Color.text(scheme))
                .multilineTextAlignment(.center)

            Text(appTrashed
                 ? "Your AI tools, history and logins are right where you left them."
                 : "Everything Tokenomics added is gone. Drag Tokenomics from Applications to the Trash to finish.")
                .font(Tokens.Typography.Onboarding.lede)
                .foregroundStyle(Tokens.Color.textMuted(scheme))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, Tokens.Spacing.s1)

            Button("Done", action: onDone)
                .buttonStyle(.tokenPrimary)
                .keyboardShortcut(.defaultAction)
                .padding(.top, Tokens.Spacing.s7 - 12) // 36pt

            Text("The browser extension stays until you remove it from your browser.")
                .font(Tokens.Typography.Onboarding.small)
                .foregroundStyle(Tokens.Color.textSubtle(scheme))
                .multilineTextAlignment(.center)
                .padding(.top, Tokens.Spacing.s3)
        }
        .padding(.horizontal, 40)
        .frame(maxWidth: .infinity)
    }

    // MARK: - Groups

    private struct Row: Hashable {
        let title: String
        let detail: String
    }

    private enum Kind { case removed, kept }

    /// Same structure as onboarding's brand list (`MultiSelectStep.categorySection`):
    /// heading above the card, rows inside split by hairlines. The hairlines start
    /// at the text's left edge and run to the card's right edge, so they separate
    /// items without boxing each one in. The icon sits on the heading, not on each
    /// row: it describes the whole group, and per-row icons read like checkboxes.
    private func group(label: String, rows: [Row], kind: Kind) -> some View {
        VStack(alignment: .leading, spacing: Tokens.Spacing.s2) {
            HStack(spacing: Tokens.Spacing.s2) {
                icon(for: kind)
                    .offset(y: -1) // optical: centred, the symbol sat low beside DM Sans
                Text(label)
                    .font(Tokens.Typography.Onboarding.small.weight(.medium))
                    .foregroundStyle(Tokens.Color.textMuted(scheme))
            }

            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element) { index, row in
                    itemRow(row)
                    if index < rows.count - 1 {
                        Rectangle()
                            .fill(Tokens.Color.border(scheme))
                            .frame(height: 1)
                            .padding(.leading, Tokens.Spacing.s4) // the text's left edge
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

    /// guide v4 `.check-row` text and padding, without its icon slot:
    /// 12×16 padding · label 14/500 text · sublabel 12 text-muted.
    private func itemRow(_ row: Row) -> some View {
        HStack(spacing: 0) {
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
    /// Sized to the 13pt heading it sits beside.
    @ViewBuilder
    private func icon(for kind: Kind) -> some View {
        switch kind {
        case .removed:
            Image(systemName: "trash")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Tokens.Color.textMuted(scheme))
        case .kept:
            Image(systemName: "checkmark")
                .font(.system(size: 12, weight: .semibold))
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

#Preview("Uninstalled — light") {
    UninstallView(phase: .done(appTrashed: true), onCancel: {}, onUninstall: {})
        .preferredColorScheme(.light)
}

#Preview("Uninstalled — dark") {
    UninstallView(phase: .done(appTrashed: true), onCancel: {}, onUninstall: {})
        .preferredColorScheme(.dark)
}
