import Foundation

/// What a `tokenomics://` link asks for. Parsed separately from the Apple
/// Event handler so the routing can be unit-tested.
enum DeepLinkRoute: Equatable {
    /// Widget "Share" link.
    case share
    /// Tapping a widget's body: show the popover.
    case openPopover
    /// Widget ↻ button.
    case refresh

    init?(url: URL) {
        guard url.scheme == "tokenomics" else { return nil }
        switch url.host {
        case "share": self = .share
        case "open": self = .openPopover
        case "refresh": self = .refresh
        default: return nil
        }
    }
}
