import Foundation

/// Maps directly to the API response from /api/oauth/usage
struct UsageData: Decodable, Sendable {
    /// Optional: plans without a session limit (Ultra, per the extension's captures)
    /// send `five_hour: null`. A strict decode would fail every poll for them.
    let fiveHour: UsagePeriod?
    let sevenDay: UsagePeriod?
    let sevenDayOauthApps: UsagePeriod?
    let sevenDayOpus: UsagePeriod?
    let sevenDaySonnet: UsagePeriod?
    let sevenDayCowork: UsagePeriod?
    let extraUsage: ExtraUsage?
    /// Newer responses list every limit here, including per-model weekly caps
    /// (`weekly_scoped`, e.g. Fable) that have no top-level field. Nil on older responses.
    var limits: [UsageLimit]? = nil

    /// Inferred plan type based on available usage data.
    /// Max plans include the `extra_usage` field (even when not opted in).
    /// Pro plans have per-model breakdowns but no `extra_usage`.
    var inferredPlan: PlanType {
        if extraUsage != nil {
            return .max
        } else if sevenDayOpus != nil || sevenDaySonnet != nil {
            return .pro
        } else {
            return .free
        }
    }

    enum CodingKeys: String, CodingKey {
        case fiveHour = "five_hour"
        case sevenDay = "seven_day"
        case sevenDayOauthApps = "seven_day_oauth_apps"
        case sevenDayOpus = "seven_day_opus"
        case sevenDaySonnet = "seven_day_sonnet"
        case sevenDayCowork = "seven_day_cowork"
        case extraUsage = "extra_usage"
        case limits
    }
}

/// One entry of `limits` (live 2026-11-30):
/// `{"kind":"weekly_scoped","percent":0,"resets_at":"…","scope":{"model":{"display_name":"Fable"}}}`.
struct UsageLimit: Decodable, Sendable {
    let kind: String
    let percent: Double?
    let resetsAt: Date?
    let scope: Scope?

    struct Scope: Decodable, Sendable {
        let model: Model?
        struct Model: Decodable, Sendable {
            let displayName: String?
            enum CodingKeys: String, CodingKey { case displayName = "display_name" }
        }
    }

    enum CodingKeys: String, CodingKey {
        case kind, percent, scope
        case resetsAt = "resets_at"
    }
}

struct UsagePeriod: Decodable, Sendable {
    let utilization: Double
    /// Optional because Anthropic returns `null` for periods that have no
    /// active reset window yet (e.g. `seven_day_sonnet` at zero usage).
    let resetsAt: Date?

    enum CodingKeys: String, CodingKey {
        case utilization
        case resetsAt = "resets_at"
    }
}

// In an extension so the memberwise init stays available.
extension UsagePeriod {
    /// A null or missing `utilization` reads as 0 rather than failing the whole response.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        utilization = try container.decodeIfPresent(Double.self, forKey: .utilization) ?? 0
        resetsAt = try container.decodeIfPresent(Date.self, forKey: .resetsAt)
    }
}

struct ExtraUsage: Codable, Sendable {
    let isEnabled: Bool
    let monthlyLimit: Int?
    let usedCredits: Double?
    let utilization: Double?

    enum CodingKeys: String, CodingKey {
        case isEnabled = "is_enabled"
        case monthlyLimit = "monthly_limit"
        case usedCredits = "used_credits"
        case utilization
    }

    /// Monthly limit formatted as dollars (API uses cents)
    var monthlyLimitFormatted: String {
        guard let monthlyLimit else { return "$0.00" }
        return String(format: "$%.2f", Double(monthlyLimit) / 100.0)
    }

    /// Used credits formatted as dollars
    var usedCreditsFormatted: String {
        guard let usedCredits else { return "$0.00" }
        return String(format: "$%.2f", usedCredits / 100.0)
    }
}

/// User's Claude plan, inferred from API response shape
enum PlanType: String {
    case free = "Free"
    case pro = "Pro"
    case max = "Max"
}

/// Represents the visual state of usage for icon/color decisions
enum UsageState {
    case healthy
    case caution
    case warning
    case depleted
    case error
    case loading
    case unauthenticated

    init(utilization: Double) {
        switch utilization {
        case 0..<70: self = .healthy
        case 70..<90: self = .caution
        case 90..<100: self = .warning
        default: self = .depleted
        }
    }
}
