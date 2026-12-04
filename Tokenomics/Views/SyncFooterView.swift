import SwiftUI

/// Footer showing last sync time, refresh button, display mode picker, and settings gear
struct SyncFooterView: View {
    let lastSynced: Date?
    let isLoading: Bool
    let onRefresh: () -> Void
    let onSettings: () -> Void
    let showDisplayMode: Bool
    var updateAvailable: Bool = false
    var isStale: Bool = false
    var viewModel: UsageViewModel
    /// Called when the debug button is tapped. Only rendered when `BuildInfo.showsDebugTools`.
    var onDebug: (() -> Void)? = nil

    @Environment(\.tokenomicsTextSize) private var textSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Accumulates a full turn per refresh, so each one spins exactly once.
    @State private var spinDegrees: Double = 0

    private var syncText: String {
        guard let lastSynced else { return "Not yet synced" }
        let interval = Date.now.timeIntervalSince(lastSynced)

        if interval < 60 {
            return "Updated just now"
        } else {
            let minutes = Int(interval / 60)
            if minutes >= 60 {
                let hours = minutes / 60
                return "Updated \(hours)h ago"
            }
            return "Updated \(minutes)m ago"
        }
    }

    var body: some View {
        HStack {
            TimelineView(.periodic(from: .now, by: 60)) { _ in
                Text(syncText)
                    .scaledFont(.caption)
                    .foregroundStyle(Tokens.Popover.textSubtle)
                    .help(isStale ? "Rate limited — showing most recent available data." : "")
            }

            Spacer()

            // Refresh button
            // Ignores taps mid-refresh instead of `.disabled`, which would dim
            // the arrow and hide its spin.
            Button { if !isLoading { onRefresh() } } label: {
                Image(systemName: "arrow.clockwise")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 13 * textSize.iconScale, height: 13 * textSize.iconScale)
                    .rotationEffect(.degrees(spinDegrees), anchor: .refreshArrowCenter)
                    .frame(width: 28 * textSize.iconScale, height: 28 * textSize.iconScale)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(Tokens.Popover.textMuted)
            // Icon-only: without a label VoiceOver reads the symbol name.
            .accessibilityLabel("Refresh")
            .onChange(of: viewModel.refreshCount) { _, _ in
                guard !reduceMotion else { return }
                withAnimation(Tokens.Motion.refreshSpin) { spinDegrees += 360 }
            }

            // Display mode dropdown (only with multiple providers)
            if showDisplayMode {
                Divider()
                    .frame(height: 12)

                DisplayModeMenuView(viewModel: viewModel)
                    .frame(height: 16 * textSize.iconScale)
            }

            Divider()
                .frame(height: 12)

            // Settings gear
            Button(action: onSettings) {
                Image(systemName: "gearshape")
                    .font(.system(size: 13 * textSize.iconScale))
                    .attentionOnAppear(updateAvailable)
                    .frame(width: 28 * textSize.iconScale, height: 28 * textSize.iconScale)
                    .contentShape(Rectangle())
                    .overlay(alignment: .topTrailing) {
                        if updateAvailable {
                            Circle()
                                .fill(.blue)
                                .frame(width: 6, height: 6)
                                .offset(x: 2, y: -2)
                        }
                    }
            }
            .buttonStyle(.plain)
            .foregroundStyle(Tokens.Popover.textMuted)
            .accessibilityLabel(updateAvailable ? "Settings, update available" : "Settings")

            // Debug button — only rendered in beta/debug builds (never in stable releases)
            if BuildInfo.showsDebugTools, let onDebug {
                Divider()
                    .frame(height: 12)

                Button(action: onDebug) {
                    Text("Debug")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(viewModel.demoModeEnabled ? Color.orange : Color.secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                        .background(
                            RoundedRectangle(cornerRadius: 4)
                                .fill(viewModel.demoModeEnabled ? Color.orange.opacity(0.15) : Color.clear)
                        )
                }
                .buttonStyle(.plain)
                .help("Open debug controls (beta/debug builds only)")
            }
        }
    }
}
