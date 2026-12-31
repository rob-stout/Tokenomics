using System.Text.Json;

namespace Tokenomics.Core.Mapping;

/// The rate_limits part of a Codex session file.
public static class CodexUsage
{
    public static UsageSnapshot Map(string? rateLimitsJson, DateTimeOffset now)
    {
        JsonElement? limits = rateLimitsJson is null ? null : Json.Parse(rateLimitsJson);
        // Ordered by length, not by slot: some plans send the weekly window first.
        var windows = new[] { limits.Get("primary"), limits.Get("secondary") }.OfType<JsonElement>().Select(w => Read(w, now)).ToList();
        var session = windows.FindIndex(w => w.Duration < TimeSpan.FromDays(1));
        if (session > 0) windows.Reverse();

        return new UsageSnapshot(
            windows.Count > 0 ? windows[0] : new WindowUsage("5-Hour Window", 0, null, TimeSpan.FromHours(5), "No active session"),
            windows.Count > 1 ? windows[1] : null,
            Plan(limits),
            CreditsBalance: limits.Get("credits").String("balance"));
    }

    static WindowUsage Read(JsonElement? window, DateTimeOffset now)
    {
        var minutes = window.Integer("window_minutes") ?? throw new UnreadableUsageException("Window without a length");
        var used = window.Number("used_percent") ?? throw new UnreadableUsageException("Window without a percentage");
        var resets = Json.FromSeconds(window.Number("resets_at") ?? throw new UnreadableUsageException("Window without a reset"));
        // Codex only writes during a session, so the file can be weeks old.
        var expired = resets <= now;
        return new WindowUsage(Label(minutes), expired ? 0 : used, expired ? null : resets, TimeSpan.FromMinutes(minutes),
            expired ? "No recent Codex session" : null);
    }

    static string Label(int minutes)
    {
        bool Near(int target) => Math.Abs(minutes - target) <= target * 0.05;
        if (Near(300)) return "5-Hour Window";
        if (Near(10_080)) return "Weekly";
        if (Near(43_200)) return "Monthly";
        return minutes >= 1_440
            ? $"{Json.Whole(minutes / 1_440.0)}-Day Window"
            : $"{Math.Max(1, Json.Whole(minutes / 60.0) ?? 1)}-Hour Window";
    }

    static string Plan(JsonElement? limits)
    {
        if (limits.String("plan_type") is { Length: > 0 } plan) return Text.Capitalised(plan);
        var credits = limits.Get("credits");
        return credits.Flag("unlimited") == true ? "Pro" : credits.Flag("has_credits") == true ? "Plus" : "Free";
    }
}
