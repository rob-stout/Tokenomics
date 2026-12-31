using System.Globalization;
using System.Text.Json;

namespace Tokenomics.Core.Mapping;

/// GitHub's copilot_internal/user response. Follows VS Code's own quota reading.
public static class CopilotUsage
{
    const string NoSeatUsage = "Usage isn't available for this seat";

    public static UsageSnapshot Map(string json, TimeZoneInfo zone, CultureInfo culture)
    {
        JsonElement? info = Json.Parse(json);
        var plan = Plan(info);
        if (info.String("access_type_sku") == "subscription_ended") return Message("Copilot", "Subscription ended", plan);

        var quotas = info.Get("quota_snapshots");
        // Free accounts come first: they report counted quotas in either of two shapes.
        if (info.Get("monthly_quotas").Integer("chat") is not null || IsFreeByQuota(info, quotas)) return Free(info, quotas, plan, zone);

        var premium = Quota.Read(quotas.Get("premium_interactions"));
        return premium is null || !(premium.IsUnlimited || premium.Entitlement > 0)
            ? Message("Copilot Usage", NoSeatUsage, plan)
            : Paid(info, premium, plan, zone, culture);
    }

    static UsageSnapshot Message(string label, string text, string plan) =>
        new(new WindowUsage(label, 0, null, TimeSpan.Zero, text), null, plan);

    static UsageSnapshot Free(JsonElement? info, JsonElement? quotas, string plan, TimeZoneInfo zone)
    {
        var resets = info.String("limited_user_reset_date") is { } text ? ResetDate(text) : PaidReset(info);
        var cycle = Cycle(resets, zone);

        WindowUsage? Bar(string label, string key)
        {
            var quota = Quota.Read(quotas.Get(key));
            var limit = info.Get("monthly_quotas").Integer(key) ?? quota?.Entitlement ?? 0;
            // Nothing known about what's left: 0% used, never a false 100%.
            var used = limit - (info.Get("limited_user_quotas").Integer(key) ?? quota?.RemainingOf(limit) ?? limit);
            var percent = limit > 0 ? (double)used / limit * 100 : 0;
            return new WindowUsage(label, Math.Min(percent, 999), resets, cycle, $"{used} / {limit} used");
        }

        var completions = Bar("Completions", "completions")!;
        var hasCompletions = (info.Get("monthly_quotas").Integer("completions") ?? Quota.Read(quotas.Get("completions"))?.Entitlement ?? 0) > 0;
        return new UsageSnapshot(Bar("Chat", "chat")!, hasCompletions ? completions : null, plan);
    }

    /// Chat and completions are unlimited on paid plans, so the one meter is AI credits
    /// (token billing) or premium requests (older plans).
    static UsageSnapshot Paid(JsonElement? info, Quota premium, string plan, TimeZoneInfo zone, CultureInfo culture)
    {
        var credits = info.Flag("token_based_billing") ?? premium.TokenBased ?? false;
        var resets = premium.ResetsAt ?? PaidReset(info);
        double percent = 0;
        string text;
        if (premium.IsUnlimited)
        {
            text = credits && premium.CreditsUsed >= 0
                ? $"{Text.Count(Json.Whole(premium.CreditsUsed) ?? 0, culture)} credits used" : "Unlimited";
        }
        else
        {
            var limit = premium.Entitlement ?? 0;
            // percent_remaining is fractional, so more exact than the counts.
            percent = Math.Max(0, premium.PercentRemaining is { } left ? 100 - left
                : (premium.QuotaRemaining ?? premium.Remaining) is { } remaining ? (limit - remaining) / limit * 100 : 0);
            var used = Json.Whole(credits && premium.QuotaRemaining is { } quota ? limit - quota : limit * percent / 100) ?? 0;
            text = credits ? $"{Text.Count(used, culture)} / {Text.Count(limit, culture)} credits used" : $"{used} / {limit} used";
        }
        return new UsageSnapshot(
            new WindowUsage(credits ? "AI Credits" : "Premium Requests", Math.Min(percent, 999), resets,
                resets is null ? TimeSpan.Zero : Cycle(resets, zone), text, ShowsResetWithOverride: true),
            null, plan);
    }

    /// One calendar month back from the reset, in the user's time zone.
    static TimeSpan Cycle(DateTimeOffset? resets, TimeZoneInfo zone)
    {
        if (resets is not { } end) return TimeSpan.FromDays(31); // no date: never shown, but kept equal to the Mac
        var start = TimeZoneInfo.ConvertTime(end, zone).DateTime.AddMonths(-1);
        if (zone.IsInvalidTime(start)) start = start.AddHours(1); // skipped when clocks go forward
        return end - new DateTimeOffset(start, zone.GetUtcOffset(start));
    }

    static DateTimeOffset? PaidReset(JsonElement? info) =>
        (info.String("quota_reset_date_utc") ?? info.String("quota_reset_date")) is { } text ? ResetDate(text) : null;

    /// Only the date part counts, and it is a UTC date.
    static DateTimeOffset? ResetDate(string text) =>
        DateOnly.TryParseExact(text.Length > 10 ? text[..10] : text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day)
            ? new DateTimeOffset(day.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero) : null;

    static bool IsFreeSku(JsonElement? info) => info.String("access_type_sku") is "free_limited_copilot" or "free_educational_quota";

    static bool IsFreeByQuota(JsonElement? info, JsonElement? quotas)
    {
        var chat = Quota.Read(quotas.Get("chat"));
        if (IsFreeSku(info)) return chat?.Entitlement > 0;
        return Quota.Read(quotas.Get("premium_interactions")) is { IsUnlimited: false } premium && (premium.Entitlement ?? 0) <= 0
            && chat is { IsUnlimited: false, Entitlement: > 0 };
    }

    static string Plan(JsonElement? info)
    {
        if (IsFreeSku(info)) return "Free";
        var (sku, plan) = (info.String("access_type_sku"), info.String("copilot_plan"));
        if (sku == "subscription_ended") return "Subscription ended";
        return plan?.ToLowerInvariant() switch
        {
            "individual" => "Pro",
            "individual_pro" => "Pro+",
            "individual_max" => "Max",
            "business" => "Business",
            "enterprise" => "Enterprise",
            "individual_edu" => "Edu",
            _ => sku switch
            {
                "copilot_for_business" or "copilot_business" => "Business",
                "copilot_enterprise" => "Enterprise",
                "copilot_for_individual" or "copilot_individual" => "Pro",
                _ => string.IsNullOrEmpty(plan) ? "Free" : Text.Capitalised(plan),
            },
        };
    }

    /// Numbers arrive as numbers or text; an entitlement of -1 means unlimited.
    sealed record Quota(long? Entitlement, long? Remaining, double? QuotaRemaining, double? PercentRemaining,
        double? CreditsUsed, double? ResetSeconds, bool? Unlimited, bool? TokenBased)
    {
        public static Quota? Read(JsonElement? q) => q is null ? null : new(
            Json.Whole(q.FlexibleNumber("entitlement")), Json.Whole(q.FlexibleNumber("remaining")), q.FlexibleNumber("quota_remaining"),
            q.FlexibleNumber("percent_remaining"), q.FlexibleNumber("credits_used"), q.FlexibleNumber("quota_reset_at"),
            q.FlexibleFlag("unlimited"), q.FlexibleFlag("token_based_billing"));

        public bool IsUnlimited => Unlimited == true || Entitlement == -1;

        public long? RemainingOf(long limit) => Remaining ?? (QuotaRemaining is { } left ? Json.Whole(left)
            : PercentRemaining is { } percent && limit > 0 ? Json.Whole(limit * percent / 100) : null);

        /// Seconds, or milliseconds when the number is too large to be seconds.
        public DateTimeOffset? ResetsAt => ResetSeconds is > 0 and < 1e14 and var raw ? Json.FromSeconds(raw > 1e11 ? raw / 1000 : raw) : null;
    }
}
