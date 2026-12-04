import SwiftUI

/// The success mark for a finished flow: a 64pt circle tinted `success` at 16%
/// with a semibold checkmark, popping in once when it appears.
struct DoneCheck: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        ZStack {
            Circle()
                .fill(Tokens.Color.success(scheme).opacity(0.16))
            Image(systemName: "checkmark")
                .font(.system(size: 32, weight: .semibold))
                .foregroundStyle(Tokens.Color.success(scheme))
        }
        .frame(width: 64, height: 64)
        .successPop()
    }
}
