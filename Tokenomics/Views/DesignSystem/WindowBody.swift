import SwiftUI

// The inset every onboarding-style window puts around its content: 32 top,
// 40 sides, 28 bottom (brand guide v4 "Window chrome", mockup `.winbody`).
// One modifier so the onboarding steps and the uninstall window can't drift.

extension View {
    /// Wraps content in the standard window-body inset.
    func windowBody() -> some View {
        modifier(WindowBodyModifier())
    }
}

private struct WindowBodyModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(.top, Tokens.Spacing.s6)         // 32pt
            // A literal 40, not Tokens.Spacing.s7 (48): the mockup's side inset
            // sits between two scale steps. The chooser once drifted to s7.
            .padding(.horizontal, 40)
            .padding(.bottom, Tokens.Spacing.s5 + 4)  // 28pt
    }
}
