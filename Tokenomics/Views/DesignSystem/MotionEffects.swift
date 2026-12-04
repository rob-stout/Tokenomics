import SwiftUI

// Reusable motion for the popover and onboarding. Values live in
// Tokens.Motion (cited to the brand guidelines' motion table); every effect
// here is skipped when the user has Reduce Motion on.

extension View {
    /// One-shot "pop" for a success mark the moment it appears.
    func successPop() -> some View {
        modifier(SuccessPopModifier())
    }

    /// Draws the eye once when an alert symbol appears (if `isEnabled`).
    func attentionOnAppear(_ isEnabled: Bool = true) -> some View {
        modifier(AttentionOnAppearModifier(isEnabled: isEnabled))
    }

    /// Small bounce each time the pointer moves onto the view.
    func bounceOnHover() -> some View {
        modifier(BounceOnHoverModifier())
    }
}

/// The mark is always drawn at full size; the pop plays on top when it can.
/// The earlier keyframeAnimator version drew nothing until its animation
/// started, so the check vanished in static previews and snapshots.
private struct SuccessPopModifier: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var scale: CGFloat = 1

    func body(content: Content) -> some View {
        content
            .scaleEffect(scale)
            .task {
                guard !reduceMotion else { return }
                // Start small (no animation), let that frame land, then
                // overshoot and settle.
                var instant = Transaction()
                instant.disablesAnimations = true
                withTransaction(instant) { scale = Tokens.Motion.successPopStart }
                try? await Task.sleep(for: .milliseconds(16))
                for step in Tokens.Motion.successPopScales {
                    withAnimation(.spring(duration: step.duration)) { scale = step.scale }
                    try? await Task.sleep(for: .seconds(step.duration))
                }
            }
    }
}

private struct AttentionOnAppearModifier: ViewModifier {
    let isEnabled: Bool
    @State private var trigger = 0

    func body(content: Content) -> some View {
        Group {
            // Symbol effects already honor Reduce Motion on their own.
            if #available(macOS 15.0, *) {
                content.symbolEffect(.wiggle, options: .nonRepeating, value: trigger)
            } else {
                content.symbolEffect(.bounce, options: .nonRepeating, value: trigger)
            }
        }
        .onAppear { if isEnabled { trigger += 1 } }
    }
}

private struct BounceOnHoverModifier: ViewModifier {
    @State private var trigger = 0

    func body(content: Content) -> some View {
        content
            .symbolEffect(.bounce, options: .nonRepeating, value: trigger)
            .onHover { isInside in if isInside { trigger += 1 } }
    }
}
