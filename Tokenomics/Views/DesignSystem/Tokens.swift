import SwiftUI
#if canImport(AppKit)
import AppKit
#endif

// MARK: - Tokens (hand-written part)
//
// Colors, spacing and radius are GENERATED into Tokens+Generated.swift from
// design-tokens/tokens.json (run `node scripts/build-tokens.mjs`). This file
// keeps typography and motion, which aren't in the token pipeline yet.
// Anti-patterns: see "Anti-patterns (Swift)" in trytokenomics-site/design-system.md
// — never reach for `Color.accentColor`, `.body`, `Color(.controlBackgroundColor)`.
//
// Two ways to consume theme-aware colors (pick one per view):
//   1. Tokens.Color.text(scheme)   — explicit ColorScheme arg, type-safe.
//      Requires `@Environment(\.colorScheme) var scheme` in the view.
//   2. Tokens.DynamicColor.text    — auto-flips via dynamic NSColor.
// On the popover's material use Tokens.Popover.*; in widgets, Tokens.Widget.*.

extension Tokens {

    // MARK: - Typography
    //
    // Three type systems, by surface (MD section 03):
    //   Onboarding wizard → Hedvig + DM Sans (bundled)
    //   Popover / Settings → SF Pro via .system(...)
    //   Widget → SF Pro via WidgetKit caption styles
    //
    // Quick decision rule (MD line 531): if the user is in the guided onboarding
    // flow (window with stepper), use `Onboarding.*`. Otherwise `App.*` /
    // `Widget.*`.

    enum Typography {

        // Onboarding wizard — Hedvig (H1) + DM Sans (UI/body).
        // Both fonts are bundled at Resources/Fonts/ and auto-registered via
        // ATSApplicationFontsPath in Info.plist. PostScript family names
        // verified from the binaries: "Hedvig Letters Serif" and "DM Sans".
        // Variable fonts — apply weight via `.weight(...)` rather than
        // per-instance PostScript names.
        enum Onboarding {
            /// "OpenAI is connected." — Welcome + Done celebration.
            static let h1 = SwiftUI.Font.custom("Hedvig Letters Serif", size: 30)

            /// "Couldn't install the Codex CLI" — every flow-screen headline.
            static let h2 = SwiftUI.Font.custom("DM Sans", size: 22).weight(.semibold)

            /// Inline section heads.
            static let h3 = SwiftUI.Font.custom("DM Sans", size: 17).weight(.semibold)

            /// Subheadline body under a headline (`.lede`).
            static let lede = SwiftUI.Font.custom("DM Sans", size: 15)

            /// Default body.
            static let body = SwiftUI.Font.custom("DM Sans", size: 14)

            /// Captions, helpers.
            static let small = SwiftUI.Font.custom("DM Sans", size: 13)

            /// Step labels, badges, group labels.
            static let micro = SwiftUI.Font.custom("DM Sans", size: 11).weight(.medium)

            /// Number inside the .step-mark circle.
            static let stepperNumber = SwiftUI.Font.custom("DM Sans", size: 11).weight(.semibold)

            /// Centered titlebar text.
            static let windowTitle = SwiftUI.Font.custom("DM Sans", size: 13).weight(.medium)
        }

        // Popover / Settings — SF Pro (system). Never `.body`/`.title`/etc.
        // (those pull dynamic type and break design intent).
        enum App {
            /// Popover section headers.
            static let sectionTitle = SwiftUI.Font.system(size: 14, weight: .semibold)

            /// Most popover/settings text.
            static let body = SwiftUI.Font.system(size: 13, weight: .regular)

            /// Status text, labels.
            static let caption = SwiftUI.Font.system(size: 12, weight: .medium)

            /// Provider scopes, "Updated just now".
            static let tiny = SwiftUI.Font.system(size: 11, weight: .regular)

            /// UPPERCASE section labels (popover).
            static let micro = SwiftUI.Font.system(size: 10.5, weight: .semibold)
        }

        // Widget — pulled from TokenomicsWidgetEntryView.swift.
        enum Widget {
            /// "Tokenomics" header (12pt semibold).
            static let caption = SwiftUI.Font.caption.weight(.semibold)

            /// Relative time, plan label (11pt regular).
            static let caption2 = SwiftUI.Font.caption2

            /// Bar-row labels, ShareCTA arrow (9pt).
            static let tiny = SwiftUI.Font.system(size: 9)
        }
    }

    // MARK: - Motion

    enum Motion {
        static let fast: Double     = 0.12 // hover states
        static let standard: Double = 0.22 // default
        static let slow: Double     = 0.42 // scroll-enter, card reveals

        /// Default easing — matches CSS cubic-bezier(.2,.7,.2,1).
        static let ease = Animation.timingCurve(0.2, 0.7, 0.2, 1, duration: standard)

        // Per-behavior curves — docs/brand/tokenomics-brand-guidelines.html,
        // "Motion rules" table. All custom motion is skipped under Reduce Motion.

        /// Bars: width 0→final, 500ms, cubic-bezier(.25,.46,.45,.94).
        static let barFill = Animation.timingCurve(0.25, 0.46, 0.45, 0.94, duration: 0.5)
        /// Pace dot rides in with the fill on the same curve but slower, so it
        /// trails the fill and lands last — that last beat draws the eye to it.
        static let paceSlide = Animation.timingCurve(0.25, 0.46, 0.45, 0.94, duration: 0.8)
        /// Refresh button: one full turn per refresh. Fetches are near-instant,
        /// so a single turn reads as "done" rather than an open-ended spinner.
        static let refreshSpin = Animation.easeOut(duration: 0.6)

        /// Success pop (onboarding "connected"): scale 0.6 → 1.15 → 0.95 → 1.
        /// Not in the brand table — app-only value, added with this motion pass.
        static let successPopScales: [(scale: CGFloat, duration: Double)] = [
            (1.15, 0.18), (0.95, 0.12), (1.0, 0.12)
        ]
        static let successPopStart: CGFloat = 0.6

        /// Confetti on the onboarding "connected" screen. Tuned by Rob in the
        /// HTML motion study (2026-10-29); units are points and seconds in the
        /// 680pt-wide onboarding window.
        enum Confetti {
            static let originX: CGFloat = 0.5    // fraction of width
            static let originY: CGFloat = 0      // fraction of height (top edge)
            static let depth: Double = 0.2       // how far pieces pop toward the viewer
            static let aimDegrees: Double = 0    // 0° = up
            static let spreadDegrees: Double = 360
            static let pop: Double = 800         // max launch speed, pt/s
            static let gravity: Double = 1100    // pt/s²
            static let drag: Double = 0.4        // linear air drag, 1/s
            static let emitDuration: Double = 0.14
            static let density: Double = 1680    // pieces per second (235 total)
        }
    }
}

// MARK: - Previews

private struct BrandSwatch: Identifiable {
    let id: String
    let color: SwiftUI.Color
}

private let brandConstants: [BrandSwatch] = [
    .init(id: "ink950",   color: Tokens.Color.ink950),
    .init(id: "ink900",   color: Tokens.Color.ink900),
    .init(id: "ink850",   color: Tokens.Color.ink850),
    .init(id: "ink800",   color: Tokens.Color.ink800),
    .init(id: "ink700",   color: Tokens.Color.ink700),
    .init(id: "brand600", color: Tokens.Color.brand600),
    .init(id: "brand500", color: Tokens.Color.brand500),
    .init(id: "brand400", color: Tokens.Color.brand400),
    .init(id: "brand300", color: Tokens.Color.brand300),
    .init(id: "brand200", color: Tokens.Color.brand200),
    .init(id: "brand50",  color: Tokens.Color.brand50),
    .init(id: "cream25",  color: Tokens.Color.cream25),
    .init(id: "cream50",  color: Tokens.Color.cream50),
    .init(id: "cream100", color: Tokens.Color.cream100),
    .init(id: "cream200", color: Tokens.Color.cream200),
]

#Preview("Brand constants") {
    ScrollView {
        VStack(alignment: .leading, spacing: Tokens.Spacing.s2) {
            ForEach(brandConstants) { swatch in
                HStack(spacing: Tokens.Spacing.s3) {
                    RoundedRectangle(cornerRadius: Tokens.Radius.xs)
                        .fill(swatch.color)
                        .frame(width: 60, height: 32)
                        .overlay(
                            RoundedRectangle(cornerRadius: Tokens.Radius.xs)
                                .stroke(Tokens.DynamicColor.border, lineWidth: 1)
                        )
                    Text(swatch.id).font(Tokens.Typography.Onboarding.small)
                }
            }
        }
        .padding(Tokens.Spacing.s5)
    }
    .frame(width: 320, height: 480)
    .background(Tokens.DynamicColor.bg)
}

#Preview("Theme tokens — light") {
    themeTokenGrid(scheme: .light)
        .frame(width: 360, height: 520)
        .preferredColorScheme(.light)
}

#Preview("Theme tokens — dark") {
    themeTokenGrid(scheme: .dark)
        .preferredColorScheme(.dark)
        .frame(width: 360, height: 520)
}

@ViewBuilder
private func themeTokenGrid(scheme: ColorScheme) -> some View {
    VStack(alignment: .leading, spacing: Tokens.Spacing.s3) {
        Group {
            themeRow("bg",            color: Tokens.Color.bg(scheme))
            themeRow("bgSubtle",      color: Tokens.Color.bgSubtle(scheme))
            themeRow("surface",       color: Tokens.Color.surface(scheme))
            themeRow("surfaceHover",  color: Tokens.Color.surfaceHover(scheme))
            themeRow("border",        color: Tokens.Color.border(scheme))
            themeRow("borderStrong",  color: Tokens.Color.borderStrong(scheme))
            themeRow("text",          color: Tokens.Color.text(scheme))
            themeRow("textMuted",     color: Tokens.Color.textMuted(scheme))
            themeRow("textSubtle",    color: Tokens.Color.textSubtle(scheme))
        }
        Group {
            themeRow("accent",        color: Tokens.Color.accent(scheme))
            themeRow("actionPrimary", color: Tokens.Color.actionPrimary(scheme))
            themeRow("success",       color: Tokens.Color.success(scheme))
            themeRow("warning",       color: Tokens.Color.warning(scheme))
            themeRow("danger",        color: Tokens.Color.danger(scheme))
        }
    }
    .padding(Tokens.Spacing.s5)
    .background(Tokens.Color.bg(scheme))
}

@ViewBuilder
private func themeRow(_ name: String, color: SwiftUI.Color) -> some View {
    HStack(spacing: Tokens.Spacing.s3) {
        RoundedRectangle(cornerRadius: Tokens.Radius.xs)
            .fill(color)
            .frame(width: 60, height: 28)
            .overlay(
                RoundedRectangle(cornerRadius: Tokens.Radius.xs)
                    .stroke(Tokens.DynamicColor.border, lineWidth: 1)
            )
        Text(name).font(Tokens.Typography.Onboarding.small)
    }
}

#Preview("Onboarding typography") {
    VStack(alignment: .leading, spacing: Tokens.Spacing.s4) {
        Text("OpenAI is connected.").font(Tokens.Typography.Onboarding.h1)
        Text("Install Homebrew").font(Tokens.Typography.Onboarding.h2)
        Text("Tokenomics will run:").font(Tokens.Typography.Onboarding.h3)
        Text("Tokenomics needs Homebrew to install Node.js.")
            .font(Tokens.Typography.Onboarding.lede)
        Text("Body copy default size.").font(Tokens.Typography.Onboarding.body)
        Text("Helper / sublabel text.").font(Tokens.Typography.Onboarding.small)
        Text("MICRO LABEL").font(Tokens.Typography.Onboarding.micro).tracking(1.5)
    }
    .foregroundStyle(Tokens.DynamicColor.text)
    .padding(Tokens.Spacing.s5)
    .background(Tokens.DynamicColor.bg)
    .frame(width: 360, height: 360)
}
