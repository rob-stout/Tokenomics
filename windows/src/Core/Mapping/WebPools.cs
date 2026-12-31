namespace Tokenomics.Core.Mapping;

/// A reading as the browser extension sends it: Utilization is a fraction, 0 to 1.
public sealed record WebWindow(string Label, double Utilization, DateTimeOffset ResetsAt, TimeSpan Duration,
    string? SublabelOverride = null, bool? ShowsResetWithOverride = null);

public sealed record WebReading(string Provider, DateTimeOffset CapturedAt, bool? Estimated, WebWindow ShortWindow, WebWindow? LongWindow,
    string PlanLabel, IReadOnlyList<WebWindow>? ExtraWindows = null, UsageCredits? Credits = null);

public static class WebPools
{
    static readonly TimeSpan Retention = TimeSpan.FromHours(48);

    /// Just over two missed extension checks. ChatGPT is only read when a message is sent.
    public static TimeSpan LiveWindow(ProviderId id) => TimeSpan.FromMinutes(id switch
    {
        ProviderId.Midjourney or ProviderId.Leonardo or ProviderId.Udio or ProviderId.ElevenLabs => 25,
        ProviderId.ChatGpt => 30,
        _ => 15,
    });

    public static bool IsLive(WebReading reading, ProviderId id, DateTimeOffset now) => now - reading.CapturedAt <= LiveWindow(id);

    /// An older reading still counts until its short window resets, for up to two days.
    public static bool IsUsable(WebReading reading, ProviderId id, DateTimeOffset now) =>
        IsLive(reading, id, now) || (now - reading.CapturedAt <= Retention && reading.ShortWindow.ResetsAt > now);

    public static string PlanLabel(WebReading reading) => reading.PlanLabel.Length == 0 ? "Browser" : reading.PlanLabel;

    public static UsageSnapshot Map(WebReading reading, ProviderId id, DateTimeOffset now)
    {
        // On an old reading, a bar whose reset has passed is known to be wrong: leave it out.
        var live = IsLive(reading, id, now);
        bool Keep(WebWindow w) => live || w.ResetsAt > now;
        var extras = reading.ExtraWindows?.Where(Keep).Select(Read).ToList();
        return new UsageSnapshot(Read(reading.ShortWindow), reading.LongWindow is { } w && Keep(w) ? Read(w) : null, PlanLabel(reading),
            CapturedAt: reading.CapturedAt, Estimated: reading.Estimated, ExtraWindows: extras is { Count: > 0 } ? extras : null,
            UsageCredits: reading.Credits);
    }

    static WindowUsage Read(WebWindow w) =>
        new(w.Label, Math.Clamp(w.Utilization * 100, 0, 999), w.ResetsAt, w.Duration, w.SublabelOverride, w.ShowsResetWithOverride);

    public static string AgeText(DateTimeOffset since, DateTimeOffset now)
    {
        var age = now > since ? now - since : TimeSpan.Zero;
        return age < TimeSpan.FromHours(1) ? $"{Math.Max(1, (int)age.TotalMinutes)}m"
            : age < TimeSpan.FromHours(48) ? $"{(int)age.TotalHours}h" : $"{(int)age.TotalDays}d";
    }
}
