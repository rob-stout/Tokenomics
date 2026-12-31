import AppKit
import Combine
import Observation

/// Whether the menu bar is dark. It follows the wallpaper, not the system's light or dark
/// setting, so only the menu bar button knows. The rings need it because their shades differ.
@MainActor
@Observable
final class MenuBarAppearance {
    static let shared = MenuBarAppearance()

    private(set) var isDark = NSApp.effectiveAppearance.isDark
    @ObservationIgnored private var observation: AnyCancellable?

    /// Safe to call repeatedly: there is only ever one observer.
    func start() {
        guard observation == nil else { return }
        Task {
            // The button is created shortly after the label first appears.
            for _ in 0..<20 where observation == nil {
                if let button = StatusItemPresenter.button {
                    observation = button.publisher(for: \.effectiveAppearance)
                        .map(\.isDark)
                        .removeDuplicates()
                        .receive(on: DispatchQueue.main)
                        .sink { [weak self] dark in MainActor.assumeIsolated { self?.isDark = dark } }
                } else {
                    try? await Task.sleep(for: .milliseconds(250))
                }
            }
        }
    }
}

private extension NSAppearance {
    var isDark: Bool { bestMatch(from: [.aqua, .darkAqua, .vibrantLight, .vibrantDark]).map { [.darkAqua, .vibrantDark].contains($0) } ?? false }
}
