using System.Text.Json;

namespace Tokenomics.Core.Mapping;

/// Cursor's usage summary, plus the Grok Bot pool read with the same sign-in.
public static class CursorUsage
{
    public static UsageSnapshot Map(string summaryJson)
    {
        JsonElement? summary = Json.Parse(summaryJson);
        var plan = summary.Get("individualUsage").Get("plan");
        var used = plan.Integer("used") ?? Missing(plan, "used");
        var limit = plan.Get("breakdown").Integer("total") ?? plan.Integer("limit") ?? Missing(plan, "limit");
        var percent = plan.Number("totalPercentUsed") is > 0 and var server ? server : limit > 0 ? (double)used / limit * 100 : 0;
        var (start, end) = (Json.Date(summary.String("billingCycleStart")), Json.Date(summary.String("billingCycleEnd")));

        return new UsageSnapshot(
            new WindowUsage(limit > 0 ? "Premium Requests" : "Included Usage", Math.Min(percent, 999), end, Cycle(start, end),
                limit > 0 ? $"{used} / {limit} used" : summary.String("autoModelSelectedDisplayMessage") ?? $"{used} requests used"),
            null, Plan(summary));
    }

    /// Accounts merged with X/Grok share one weekly pool; their monthly numbers are stale.
    public static bool IsUnified(string summaryJson) => IsUnified((JsonElement?)Json.Parse(summaryJson));

    public static UsageSnapshot MapUnified(string summaryJson, string usageJson, string? planJson)
    {
        JsonElement? usage = Json.Parse(usageJson), plan = planJson is null ? null : Json.Parse(planJson);
        var percent = Math.Max(0, usage.Get("planUsage").Number("totalPercentUsed") ?? 0);
        var weekly = Milliseconds(plan.Get("planInfo"), "includedUsageResetsAt");
        return new UsageSnapshot(
            // Only a real weekly reset gets a 7-day length; otherwise the pace dot would mislead.
            new WindowUsage("Weekly Usage", Math.Min(percent, 999), weekly ?? Milliseconds(usage, "billingCycleEnd"),
                weekly is null ? TimeSpan.Zero : TimeSpan.FromDays(7), $"{Text.Fixed(percent, 1)}% of weekly allowance used"),
            null, Plan(Json.Parse(summaryJson)));
    }

    /// Fields left out mean zero or false. Nothing left reads as full, whatever the percent says.
    public static UsageSnapshot MapGrokBot(string statusJson)
    {
        JsonElement? status = Json.Parse(statusJson);
        var (start, end) = (Json.Date(status.String("currentPeriodStart")), Json.Date(status.String("nextResetTimestampUtc")));
        var percent = status.Flag("hasAvailableUsage") == true ? Math.Max(0, status.Number("usagePercent") ?? 0) : 100;
        var grok = status.String("grokPlanLabel");
        return new UsageSnapshot(
            new WindowUsage("Weekly", Math.Min(percent, 999), end, Cycle(start, end)), null,
            // "Grok Bot Plan" is what every account gets; Cursor's plan name says more.
            !string.IsNullOrEmpty(grok) && grok != "Grok Bot Plan" ? grok : status.String("cursorPlanName") ?? grok ?? "");
    }

    static bool IsUnified(JsonElement? summary) =>
        summary.String("membershipType")?.StartsWith("unified", StringComparison.OrdinalIgnoreCase) == true;

    static string Plan(JsonElement? summary)
    {
        if (summary.String("membershipType") is not { } plan) return "Free";
        if (IsUnified(summary)) plan = plan.Length > "unified_".Length ? plan["unified_".Length..] : "";
        return plan.ToLowerInvariant() is "free" or "pro" or "business" or "ultra"
            ? Text.Capitalised(plan.ToLowerInvariant()) : Text.Capitalised(plan);
    }

    static TimeSpan Cycle(DateTimeOffset? start, DateTimeOffset? end) => start is { } s && end is { } e ? e - s : TimeSpan.Zero;

    static int Missing(JsonElement? plan, string field) =>
        plan is null ? 0 : throw new UnreadableUsageException($"Plan without {field}");

    static DateTimeOffset? Milliseconds(JsonElement? parent, string name) =>
        parent.FlexibleNumber(name) is { } ms && Math.Abs(ms) < 1e14 ? Json.FromSeconds(ms / 1000) : null;
}
