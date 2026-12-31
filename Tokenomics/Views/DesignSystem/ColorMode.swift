import SwiftUI

// MARK: - Color mode (Settings › Color)

enum ColorMode: String, CaseIterable {
    case transparent
    case full

    var displayName: String {
        switch self {
        case .transparent: return "Transparent"
        case .full: return "Full Color"
        }
    }
}

private struct ColorModeKey: EnvironmentKey {
    static let defaultValue: ColorMode = .transparent
}

extension EnvironmentValues {
    /// Set at the popover's root; the Tokens.Popover bar and tab colors follow it.
    var tokenomicsColorMode: ColorMode {
        get { self[ColorModeKey.self] }
        set { self[ColorModeKey.self] = newValue }
    }
}

/// A color that follows Settings › Color, so views don't each have to check it.
struct ColorModeStyle: ShapeStyle {
    let transparent: Color
    let fullColor: Color

    func resolve(in environment: EnvironmentValues) -> Color {
        environment.tokenomicsColorMode == .full ? fullColor : transparent
    }
}

/// The same for text, whose Transparent levels (.secondary, .tertiary) aren't fixed colors:
/// the system blends them with the material.
struct ColorModeTextStyle: ShapeStyle {
    let transparent: HierarchicalShapeStyle
    let fullColor: Color

    func resolve(in environment: EnvironmentValues) -> AnyShapeStyle {
        environment.tokenomicsColorMode == .full ? AnyShapeStyle(fullColor) : AnyShapeStyle(transparent)
    }
}

#if os(macOS)
extension View {
    /// Applied once, at the popover's root. Transparent adds nothing, so macOS keeps drawing
    /// the material, text and dividers its own way. Only the base text color is set in Full
    /// Color: naming more levels would darken dividers and chevrons, which sit below them.
    @ViewBuilder
    func popoverColors(_ mode: ColorMode) -> some View {
        switch mode {
        case .transparent:
            self
        case .full:
            foregroundStyle(Tokens.FullColor.text)
                .background(Tokens.FullColor.surface, ignoresSafeAreaEdges: .all)
                .environment(\.tokenomicsColorMode, .full)
        }
    }
}
#endif
