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
        /// `checked` rows of "We'll remove", counted from the top, are done.
        case working(checked: Int)
        /// `appTrashed` is false when macOS refused to move the app (e.g. it was
        /// run from a read-only disk image), so the person must drag it themselves.
        case done(appTrashed: Bool)
    }

    var phase: Phase = .confirming
    var onCancel: () -> Void
    var onUninstall: () -> Void
    var onDone: () -> Void = {}

    @Environment(\.colorScheme) private var scheme

    /// Listed in the order of `UninstallService.Step`, which is the order the
    /// rows check off.
    private static let removed: [Row] = [
        Row(title: "Tokenomics and its settings",
            detail: "The app, its widgets and your preferences",
            step: .appAndSettings),
        Row(title: "Browser extension connection",
            detail: "The extension itself stays in your browser until you remove it there",
            step: .browserConnection),
        Row(title: "API keys saved in Tokenomics",
            detail: "Only the copies Tokenomics kept. Your accounts aren't affected",
            step: .apiKeys),
    ]

    private static let kept: [Row] = [
        Row(title: "Your AI tools",
            detail: "Claude Code, Codex, Gemini, Cursor and Copilot stay installed"),
        Row(title: "Your history, settings and logins",
            detail: "Everything those tools saved stays exactly where it is"),
    ]

    var body: some View {
        // No in-window title: the native title bar already says "Uninstall
        // Tokenomics". Onboarding only repeats its title on screens with a stepper.
        VStack(spacing: 0) {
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
        // Same width as the onboarding window; height fits the content (~613pt).
        .frame(width: 720)
        .fixedSize(horizontal: false, vertical: true)
        .background(Tokens.Color.bg(scheme).ignoresSafeArea())
    }

    private var isDone: Bool {
        if case .done = phase { return true }
        return false
    }

    private var isWorking: Bool {
        if case .working = phase { return true }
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
                    Button(action: onUninstall) {
                        uninstallLabel
                    }
                    .buttonStyle(.tokenPrimary)
                }
                .disabled(isWorking)
                .padding(.top, Tokens.Spacing.s6)
            }
            .windowBody()
    }

    /// Removing the private CLI copies (thousands of files) or waiting on a
    /// Keychain prompt can take a few seconds, so the button says it's working.
    /// Spinner in the button's own text color, like the API-key step's Save.
    @ViewBuilder
    private var uninstallLabel: some View {
        if isWorking {
            HStack(spacing: Tokens.Spacing.s2) {
                CircularSpinner(size: 14, color: scheme == .dark ? Tokens.Color.ink900 : .white)
                Text("Uninstalling…")
            }
        } else {
            Text("Uninstall")
        }
    }

    // MARK: - Done

    /// Same layout as onboarding's connected state (`ConnectorView.connectedState`):
    /// done check, h1, lede, one button, small footnote.
    private func doneState(appTrashed: Bool) -> some View {
        ResultState(
            title: appTrashed ? "Tokenomics is uninstalled." : "Almost done.",
            // Hand-broken into two balanced lines (fixed-width window).
            // Not trashed: the app may be running from Downloads or a disk image,
            // not Applications, so the copy names no folder.
            ledeLines: [appTrashed
                ? "All your AI tools, history, and logins\nare right where you left them."
                : "Your settings and saved keys are gone. To finish, drag\nthe Tokenomics app (or its disk image) to the Trash."],
            footnote: "The browser extension stays until you\nremove it from your browser.",
            // Keeps this screen's current check and lede gaps; the button and
            // footnote gaps are the shared (mockup) defaults.
            spacing: ResultSpacing(checkBottom: Tokens.Spacing.s4 + 2, ledeTop: Tokens.Spacing.s1)
        ) {
            Button("Done", action: onDone)
                .buttonStyle(.tokenPrimary)
                .keyboardShortcut(.defaultAction)
        }
        .padding(.horizontal, 40)
    }

    // MARK: - Groups

    private struct Row: Identifiable {
        let title: String
        let detail: String
        /// The removal this row stands for; nil for rows that stay.
        var step: UninstallService.Step?
        var id: String { title }
    }

    private func isChecked(_ row: Row) -> Bool {
        guard case .working(let checked) = phase,
              let step = row.step,
              let index = UninstallService.Step.allCases.firstIndex(of: step) else { return false }
        return index < checked
    }

    private enum Kind { case removed, kept }

    /// Same structure as onboarding's brand list (`MultiSelectStep.categorySection`):
    /// heading above the card, rows inside split by hairlines. The hairlines start
    /// at the text's left edge and run to the card's right edge, so they separate
    /// items without boxing each one in. The icon sits on the heading, not on each
    /// row: it describes the whole group, and per-row icons read like checkboxes.
    private func group(label: String, rows: [Row], kind: Kind) -> some View {
        ListSection(label, labelStyle: .sentence, items: rows, dividerInset: Tokens.Spacing.s4) {
            icon(for: kind)
                .offset(y: -1) // optical: centred, the symbol sat low beside DM Sans
        } row: { row in
            itemRow(row)
        }
    }

    /// guide v4 `.check-row` text and padding, without its icon slot:
    /// 12×16 padding · label 14/500 text · sublabel 12 text-muted.
    private func itemRow(_ row: Row) -> some View {
        CheckOffRow(isChecked: isChecked(row)) {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title)
                    .font(Tokens.Typography.Onboarding.body.weight(.medium))
                    .foregroundStyle(Tokens.Color.text(scheme))
                Text(row.detail)
                    .font(.custom("DM Sans", size: 12))
                    .foregroundStyle(Tokens.Color.textMuted(scheme))
                    .fixedSize(horizontal: false, vertical: true)
            }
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

// MARK: - Check-off row

/// A row that, once checked, slides its text right and then pops the shared
/// step check (`StepCheck`, the setup plan's mark) into the room it opened. The check sits where the
/// text starts, next to what it confirms, rather than off at the far edge.
/// Unchecked rows keep the confirmation layout exactly, and
/// the list's hairlines stay put since the section draws them, not the row.
private struct CheckOffRow<Content: View>: View {
    let isChecked: Bool
    @ViewBuilder let content: Content

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Both start in their final state when the row is first drawn already
    /// checked (a window reopened mid-run), so nothing replays.
    @State private var textShifted: Bool
    @State private var checkShown: Bool

    /// Guide v4 `.check-row`: a 22pt icon column and a 14pt gap to the text
    /// (written as the detect step writes it, so the two agree).
    private static var checkSize: CGFloat { 22 }
    private static var checkGap: CGFloat { Tokens.Spacing.s4 - 2 }
    private static var textShift: CGFloat { checkSize + checkGap }

    init(isChecked: Bool, @ViewBuilder content: () -> Content) {
        self.isChecked = isChecked
        self.content = content()
        _textShifted = State(initialValue: isChecked)
        _checkShown = State(initialValue: isChecked)
    }

    var body: some View {
        HStack(spacing: 0) {
            content
            Spacer(minLength: 0)
        }
        .padding(.leading, textShifted ? Self.textShift : 0)
        // Centred on the row, like `.check-row`'s `align-items: center`.
        .overlay(alignment: .leading) {
            if checkShown {
                StepCheck(done: true, size: Self.checkSize)
                    .successPop()
                    .accessibilityLabel("Removed")
            }
        }
        .task(id: isChecked) { await checkOff() }
    }

    /// Slide first, then the pop, so the check lands in space that's already
    /// open. Slide (0.22 s) + pop (~0.45 s) fit inside the 0.8 s between checks.
    private func checkOff() async {
        guard isChecked, !checkShown else { return }
        guard !reduceMotion else {
            textShifted = true
            checkShown = true
            return
        }
        withAnimation(Tokens.Motion.ease) { textShifted = true }
        try? await Task.sleep(for: .seconds(Tokens.Motion.standard))
        checkShown = true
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

#Preview("Uninstalling (row 1 checked) — light") {
    UninstallView(phase: .working(checked: 1), onCancel: {}, onUninstall: {})
        .preferredColorScheme(.light)
}

#Preview("Uninstalling (row 1 checked) — dark") {
    UninstallView(phase: .working(checked: 1), onCancel: {}, onUninstall: {})
        .preferredColorScheme(.dark)
}

/// Click Uninstall to see the real sequence: the view model's own pacing over
/// fake steps, the row checks popping in, then the done screen's pop. Nothing
/// is removed; Done resets the preview.
#Preview("Uninstall flow — click Uninstall") {
    @Previewable @State var model = UninstallPreviewRun.makeModel()
    UninstallView(
        phase: model.phase,
        onCancel: {},
        onUninstall: { model.uninstall() },
        onDone: { model = UninstallPreviewRun.makeModel() }
    )
    .preferredColorScheme(.dark)
}

/// Fake steps for the interactive preview, finishing in removal order like the
/// real ones: the browser manifests and keys at once, the app's own files
/// (which include the private CLI copies) after a couple of seconds.
@MainActor
private enum UninstallPreviewRun {
    static func makeModel() -> UninstallViewModel {
        UninstallViewModel(
            run: { progress in
                try? await Task.sleep(for: .milliseconds(100))
                progress(.browserConnection)
                progress(.apiKeys)
                try? await Task.sleep(for: .seconds(2))
                progress(.appAndSettings)
                return true
            },
            quit: {},
            showWindow: {},
            pacing: .live
        )
    }
}
