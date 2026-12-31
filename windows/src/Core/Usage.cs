using System.Globalization;

namespace Tokenomics.Core;

/// One usage bar. ResetsAt is null when there is no reset date (Swift: .distantFuture).
public sealed record WindowUsage(
    string Label, double Utilization, DateTimeOffset? ResetsAt, TimeSpan Duration,
    string? SublabelOverride = null, bool? ShowsResetWithOverride = null)
{
    public const string ResetPendingText = "Reset — refreshing…";

    /// How far through the window we are, 0 to 1. 0 also means "no pace to show".
    public double Pace(DateTimeOffset now)
    {
        if (Duration <= TimeSpan.Zero || ResetsAt is not { } resets) return 0;
        var remaining = Math.Clamp((resets - now).TotalSeconds, 0, Duration.TotalSeconds);
        return (Duration.TotalSeconds - remaining) / Duration.TotalSeconds;
    }

    public string ResetText(DateTimeOffset now, TimeZoneInfo zone, CultureInfo culture)
    {
        if (SublabelOverride is { } text)
        {
            if (ShowsResetWithOverride != true || ResetsAt is null) return text;
            var reset = (this with { SublabelOverride = null }).ResetText(now, zone, culture);
            return $"{text} · {char.ToLowerInvariant(reset[0])}{reset[1..]}";
        }
        // Every provider sets an override when there's no date; this only guards a mistake.
        if (ResetsAt is not { } resets) return "";
        return Core.ResetText.Describe(resets, now, zone) switch
        {
            { Kind: ResetKind.Passed } => "Resetting now",
            { Kind: ResetKind.Today } => "Resets today",
            { Kind: ResetKind.Tomorrow } => "Resets tomorrow",
            // A weekday only names a day within the coming week.
            { Kind: ResetKind.Later } r => "Resets " + (r.Hours < 6 * 24
                ? r.Local.ToString("dddd", culture)
                : r.Local.ToString(culture.DateTimeFormat.MonthDayPattern.Replace("MMMM", "MMM"), culture)),
            { Hours: > 0 } r => $"Resets in {r.Hours}h {r.Minutes}m",
            var r => $"Resets in {r.Minutes}m",
        };
    }

    /// Short form for widgets: "2h 30m", "Tomorrow", "Sat".
    public string ShortResetText(DateTimeOffset now, TimeZoneInfo zone, CultureInfo culture)
    {
        if (SublabelOverride is { } text) return text;
        if (ResetsAt is not { } resets) return "";
        return Core.ResetText.Describe(resets, now, zone) switch
        {
            { Kind: ResetKind.Passed } => "Now",
            { Kind: ResetKind.Today } => "Today",
            { Kind: ResetKind.Tomorrow } => "Tomorrow",
            { Kind: ResetKind.Later } r => r.Local.ToString("ddd", culture),
            { Hours: > 0 } r => $"{r.Hours}h {r.Minutes}m",
            var r => $"{r.Minutes}m",
        };
    }

    /// Once the reset time has passed, an older percentage is known to be wrong, so the bar
    /// empties. Null means nothing changed. A reading taken at or after the reset is kept.
    public WindowUsage? ClearedIfReset(DateTimeOffset now, DateTimeOffset? readAt = null) =>
        ResetsAt is not { } resets || resets > now || readAt >= resets
            ? null
            : new WindowUsage(Label, 0, null, Duration, ResetPendingText);
}

enum ResetKind { Soon, Passed, Today, Tomorrow, Later }

static class ResetText
{
    internal readonly record struct Parts(ResetKind Kind, int Hours, int Minutes, DateTimeOffset Local);

    internal static Parts Describe(DateTimeOffset resets, DateTimeOffset now, TimeZoneInfo zone)
    {
        var seconds = (resets - now).TotalSeconds;
        var local = TimeZoneInfo.ConvertTime(resets, zone);
        if (seconds <= 0) return new(ResetKind.Passed, 0, 0, local);
        var whole = (long)seconds;
        var (hours, minutes) = ((int)(whole / 3600), (int)(whole % 3600 / 60));
        if (hours < 24) return new(ResetKind.Soon, hours, minutes, local);
        var days = (local.Date - TimeZoneInfo.ConvertTime(now, zone).Date).Days;
        return new(days switch { 0 => ResetKind.Today, 1 => ResetKind.Tomorrow, _ => ResetKind.Later }, hours, minutes, local);
    }
}

/// Amounts arrive in cents.
public sealed record ExtraUsage(bool IsEnabled, int? MonthlyLimit, double? UsedCredits, double? Utilization)
{
    public string MonthlyLimitText => "$" + Text.Fixed((MonthlyLimit ?? 0) / 100.0, 2);
    public string UsedText => "$" + Text.Fixed((UsedCredits ?? 0) / 100.0, 2);
}

/// A balance relayed by the browser extension, in whole currency units. No limit = uncapped.
public sealed record UsageCredits(double Used, double? Limit, string Currency);

public sealed record UsageSnapshot(
    WindowUsage ShortWindow, WindowUsage? LongWindow, string PlanLabel,
    ExtraUsage? ExtraUsage = null, string? CreditsBalance = null, DateTimeOffset? CapturedAt = null,
    bool? Estimated = null, IReadOnlyList<WindowUsage>? ExtraWindows = null, UsageCredits? UsageCredits = null);

static class Text
{
    /// Same digits as C's "%.Nf", which rounds exact ties to even; .NET rounds them away from zero.
    public static string Fixed(double value, int digits)
    {
        // Only values with an odd multiple of 1/2^(digits+1) can sit exactly on a tie.
        var scaled = value * Math.Pow(2, digits + 1);
        var tie = Math.Abs(scaled) < 1e15 && scaled == Math.Truncate(scaled) && scaled % 2 != 0;
        var format = "F" + digits;
        return tie
            ? Math.Round((decimal)value, digits, MidpointRounding.ToEven).ToString(format, CultureInfo.InvariantCulture)
            : value.ToString(format, CultureInfo.InvariantCulture);
    }

    public static string Count(long value, CultureInfo culture) => value.ToString("N0", culture);

    public static string Capitalised(string text) => text.Length == 0 ? text : char.ToUpperInvariant(text[0]) + text[1..];
}
