using System.Globalization;
using System.Text.Json;

namespace Tokenomics.Core.Mapping;

public enum GeminiPlan { Free, Standard, Enterprise }

/// Google reports nothing for Gemini CLI, so today's replies in its session files are counted
/// against the plan's published limits.
public static class GeminiCliUsage
{
    static readonly TimeZoneInfo Pacific = TimeZoneInfo.FindSystemTimeZoneById("America/Los_Angeles");

    public static string Label(this GeminiPlan plan) => plan == GeminiPlan.Free ? "Free (ended)" : plan.ToString();

    static (int Requests, int Tokens) DailyLimits(GeminiPlan plan) => plan switch
    {
        GeminiPlan.Free => (1000, 2_000_000),
        GeminiPlan.Standard => (1500, 3_000_000),
        _ => (2000, 4_000_000),
    };

    /// When today began for Google. Session files last written before this can be skipped.
    public static DateTimeOffset DayStart(DateTimeOffset now) => PacificMidnight(now, 0);

    public static UsageSnapshot Map(IEnumerable<string> sessionFiles, GeminiPlan plan, DateTimeOffset now, CultureInfo culture)
    {
        var (today, tomorrow, limits) = (DayStart(now), PacificMidnight(now, 1), DailyLimits(plan));
        long requests = 0, tokens = 0;
        foreach (var total in sessionFiles.SelectMany(file => RepliesSince(today, file))) (requests, tokens) = (requests + 1, tokens + total);

        WindowUsage Bar(string label, long used, int limit, string text) =>
            new(label, Math.Min((double)used / limit * 100, 100), tomorrow, TimeSpan.FromDays(1), text);
        return new UsageSnapshot(
            Bar("Tokens Today", tokens, limits.Tokens, $"{Short(tokens)} of {Short(limits.Tokens)} tokens today"),
            Bar("Requests Today", requests, limits.Requests, $"{requests} of {Text.Count(limits.Requests, culture)} requests today"),
            plan.Label(), Estimated: true);
    }

    /// Token totals of Gemini's replies. A file or message that can't be read is skipped on its own.
    static IEnumerable<int> RepliesSince(DateTimeOffset start, string file)
    {
        JsonElement? messages;
        try { messages = Json.Parse(file).Get("messages"); }
        catch (UnreadableUsageException) { yield break; }
        if (messages is not { ValueKind: JsonValueKind.Array } list) yield break;
        foreach (JsonElement? message in list.EnumerateArray())
        {
            int? total = null;
            try
            {
                if (message.String("type") == "gemini" && Json.Date(message.String("timestamp")) >= start)
                    total = message.Get("tokens").Integer("total") ?? 0;
            }
            catch (UnreadableUsageException) { }
            if (total is { } t) yield return t;
        }
    }

    static string Short(long count) => count >= 1_000_000 ? Text.Fixed(count / 1e6, 1) + "M" : count >= 1_000 ? Text.Fixed(count / 1e3, 1) + "K" : $"{count}";

    /// By the calendar, not by adding 24 hours: days are 23 or 25 hours long when clocks change.
    static DateTimeOffset PacificMidnight(DateTimeOffset now, int addDays)
    {
        var midnight = TimeZoneInfo.ConvertTime(now, Pacific).Date.AddDays(addDays);
        return new DateTimeOffset(midnight, Pacific.GetUtcOffset(midnight));
    }
}
