using System.Text.Json;

namespace Tokenomics.Core.Mapping;

/// Anthropic's /api/oauth/usage response.
public static class ClaudeUsage
{
    static readonly TimeSpan FiveHours = TimeSpan.FromHours(5), Week = TimeSpan.FromDays(7);

    public static UsageSnapshot Map(string json)
    {
        JsonElement? root = Json.Parse(json);
        var limits = root.Get("limits") is { ValueKind: JsonValueKind.Array } list ? list.EnumerateArray().ToList() : [];

        // The limits list fills in when a top-level window is missing.
        var session = Window("5-Hour Window", root.Get("five_hour"), "utilization", FiveHours, "No active session")
            ?? Window("5-Hour Window", Limit(limits, "session"), "percent", FiveHours, "No active session");
        var weekly = Window("7-Day Window", root.Get("seven_day"), "utilization", Week, "No usage yet")
            ?? Window("7-Day Window", Limit(limits, "weekly_all"), "percent", Week, "No usage yet");

        var extra = root.Get("extra_usage");
        var perModel = limits.Where(l => ((JsonElement?)l).String("kind") == "weekly_scoped").Select(l =>
        {
            var name = ((JsonElement?)l).Get("scope").Get("model").String("display_name")?.Trim();
            return Window(string.IsNullOrEmpty(name) ? "Model Weekly" : $"{name} Weekly", l, "percent", Week, "No usage yet")!;
        }).ToList();

        return new UsageSnapshot(
            // Plans with no session limit show the weekly window as the main bar.
            session ?? weekly ?? throw new UnreadableUsageException("No usage windows"),
            session is null ? null : weekly,
            extra is not null ? "Max" : root.Get("seven_day_opus") is not null || root.Get("seven_day_sonnet") is not null ? "Pro" : "Free",
            ExtraUsage: extra is null ? null : new ExtraUsage(
                extra.Flag("is_enabled") ?? throw new UnreadableUsageException("extra_usage without is_enabled"),
                extra.Integer("monthly_limit"), extra.Number("used_credits"), extra.Number("utilization")),
            ExtraWindows: perModel.Count == 0 ? null : perModel);
    }

    static JsonElement? Limit(List<JsonElement> limits, string kind)
    {
        foreach (JsonElement? limit in limits)
            if (limit.String("kind") == kind) return limit;
        return null;
    }

    static WindowUsage? Window(string label, JsonElement? period, string percent, TimeSpan duration, string noReset)
    {
        if (period is null) return null;
        var text = period.String("resets_at");
        var resets = Json.Date(text);
        if (text is not null && resets is null) throw new UnreadableUsageException("Unreadable reset date");
        return new WindowUsage(label, period.Number(percent) ?? 0, resets, duration, resets is null ? noReset : null);
    }
}
