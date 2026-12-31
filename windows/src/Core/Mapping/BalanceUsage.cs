using System.Globalization;
using System.Security.Cryptography;

namespace Tokenomics.Core.Mapping;

public sealed record DailyBalance(DateTimeOffset Date, double Balance);

/// Prepaid services only report what's left, so usage is worked out from past readings.
/// Saved on this PC; the key itself is never stored here, only a short one-way hash.
public sealed record BalanceHistory(
    double? CycleStartBalance = null, DateTimeOffset? CycleStartDate = null, double? LastKnownBalance = null, string? KeyFingerprint = null)
{
    public IReadOnlyList<DailyBalance> Days { get; init; } = [];

    /// Another account's key must not inherit this one's history. One with no hash yet is adopted.
    public BalanceHistory ForKey(string apiKey)
    {
        var fingerprint = Convert.ToHexStringLower(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(apiKey)).AsSpan(0, 8));
        return (KeyFingerprint is null || KeyFingerprint == fingerprint ? this : new BalanceHistory()) with { KeyFingerprint = fingerprint };
    }

    /// A balance that went up means a top-up, which starts a new cycle.
    public BalanceHistory Recording(double balance, DateTimeOffset now, TimeZoneInfo zone)
    {
        var toppedUp = CycleStartBalance is null || balance > (LastKnownBalance ?? 0) + 0.01;
        var today = StartOfDay(now, zone, 0);
        var days = Days.Where(d => LocalDay(d.Date, zone) != LocalDay(now, zone) || d != Days[^1]).Append(new DailyBalance(today, balance));
        var cutoff = StartOfDay(now, zone, -30);
        return this with
        {
            CycleStartBalance = toppedUp ? balance : CycleStartBalance,
            CycleStartDate = toppedUp ? now : CycleStartDate,
            LastKnownBalance = balance,
            Days = [.. days.Where(d => d.Date >= cutoff)],
        };
    }

    /// Average spent per day over the last week; 0 when there isn't enough history.
    public double AverageDaily(int days, DateTimeOffset now, TimeZoneInfo zone)
    {
        var from = AddLocalDays(now, zone, -days);
        var recent = Days.Where(d => d.Date >= from).ToList();
        if (recent.Count < 2 || recent[0].Date == recent[^1].Date) return 0;
        var used = recent[0].Balance - recent[^1].Balance;
        return used <= 0 ? 0 : used / Math.Max(1, LocalDay(recent[^1].Date, zone).DayNumber - LocalDay(recent[0].Date, zone).DayNumber);
    }

    static DateOnly LocalDay(DateTimeOffset at, TimeZoneInfo zone) => DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(at, zone).DateTime);
    static DateTimeOffset StartOfDay(DateTimeOffset at, TimeZoneInfo zone, int addDays) =>
        FromLocal(LocalDay(at, zone).AddDays(addDays).ToDateTime(TimeOnly.MinValue), zone);
    static DateTimeOffset AddLocalDays(DateTimeOffset at, TimeZoneInfo zone, int days) =>
        FromLocal(TimeZoneInfo.ConvertTime(at, zone).DateTime.AddDays(days), zone);
    static DateTimeOffset FromLocal(DateTime local, TimeZoneInfo zone)
    {
        if (zone.IsInvalidTime(local)) local = local.AddHours(1); // skipped when clocks go forward
        return new DateTimeOffset(local, zone.GetUtcOffset(local));
    }
}

public static class BalanceUsage
{
    public static UsageSnapshot MapRunway(double balance, BalanceHistory history, DateTimeOffset now, TimeZoneInfo zone, CultureInfo culture)
    {
        var text = Text.Count(Json.Whole(balance) ?? 0, culture);
        return Map(balance, history, now, zone, daysLeft => daysLeft is { } d ? $"{text} remaining · ~{d}d at current pace" : $"{text} credits remaining",
            "API", text);
    }

    public static UsageSnapshot MapStability(double balance, BalanceHistory history, DateTimeOffset now, TimeZoneInfo zone)
    {
        var text = Text.Fixed(balance, 1);
        return Map(balance, history, now, zone, daysLeft => daysLeft is { } d ? $"{text} remaining · ~{d}d at current pace" : $"{text} credits remaining",
            $"{Text.Fixed(history.CycleStartBalance ?? balance, 0)} credits", text);
    }

    static UsageSnapshot Map(double balance, BalanceHistory history, DateTimeOffset now, TimeZoneInfo zone,
        Func<long?, string> describe, string plan, string balanceText)
    {
        var start = history.CycleStartBalance ?? balance;
        var percent = start > 0 ? Math.Max(start - balance, 0) / start * 100 : 0;
        var daily = history.AverageDaily(7, now, zone);
        double? daysLeft = daily > 0.01 ? balance / daily : null;
        // Decades away is as good as never, and would overflow the calendar.
        DateTimeOffset? runsOut = daysLeft is { } days && days < 1_000_000 ? now.AddDays(days) : null;
        var duration = runsOut is { } end ? end - (history.CycleStartDate ?? now) : TimeSpan.Zero;
        return new UsageSnapshot(
            new WindowUsage("Credits", Math.Min(percent, 999), runsOut, duration < TimeSpan.FromDays(1) ? TimeSpan.FromDays(1) : duration,
                describe(daysLeft is { } d ? (long)d : null)),
            null, plan, CreditsBalance: balanceText);
    }
}
