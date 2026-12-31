import SwiftUI

/// Settings sub-screen for color: the see-through look, or the Tokenomics palette.
/// Tapping a row commits immediately; the popover and the menu bar rings change at once.
struct ColorModeView: View {
    let onDismiss: () -> Void

    @AppStorage(SettingsService.colorModeKey, store: AppDefaults.store) private var selected: ColorMode = .transparent

    var body: some View {
        VStack(spacing: 0) {
            header

            Divider()

            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(ColorMode.allCases.enumerated()), id: \.element) { index, mode in
                    optionRow(mode)
                    if index < ColorMode.allCases.count - 1 {
                        Divider().padding(.horizontal, 16)
                    }
                }

                Text("Full Color uses the Tokenomics palette for the popover and the menu bar rings.")
                    .scaledFont(.caption2)
                    .foregroundStyle(Tokens.Popover.textMuted)
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.bottom, 12)
            }
        }
    }

    // MARK: - Header

    private var header: some View {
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

            Text("Color")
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
    }

    // MARK: - Option Row

    private func optionRow(_ mode: ColorMode) -> some View {
        let isSelected = selected == mode
        return Button {
            selected = mode
        } label: {
            HStack(spacing: 8) {
                Text(mode.displayName)
                    .scaledFont(.caption)
                Spacer()
                if isSelected {
                    Image(systemName: "checkmark")
                        .scaledFont(.caption)
                        .foregroundStyle(.blue)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
    }
}

#Preview {
    ColorModeView(onDismiss: {})
        .frame(width: 360)
}
