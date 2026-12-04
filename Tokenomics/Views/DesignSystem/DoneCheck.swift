import SwiftUI

/// The success mark for a finished flow: a circle (64pt by default) tinted
/// `success` at 16% with a semibold checkmark, popping in once when it appears.
/// Smaller sizes mark single finished items, e.g. the uninstall window's rows.
struct DoneCheck: View {
    var size: CGFloat = 64

    @Environment(\.colorScheme) private var scheme

    var body: some View {
        ZStack {
            Circle()
                .fill(Tokens.Color.success(scheme).opacity(0.16))
            Image(systemName: "checkmark")
                .font(.system(size: size / 2, weight: .semibold))
                .foregroundStyle(Tokens.Color.success(scheme))
        }
        .frame(width: size, height: size)
        .successPop()
    }
}
