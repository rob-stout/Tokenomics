using System.Globalization;
using System.Text.Json;

namespace Tokenomics.Core.Mapping;

/// ElevenLabs' /v1/user/subscription response, read with the user's own key.
public static class ElevenLabsUsage
{
    public static UsageSnapshot Map(string json, CultureInfo culture)
    {
        JsonElement? sub = Json.Parse(json);
        var used = sub.Integer("character_count") ?? throw new UnreadableUsageException("No character count");
        var limit = sub.Integer("character_limit") ?? throw new UnreadableUsageException("No character limit");
        DateTimeOffset? resets = sub.Integer("next_character_count_reset_unix") is { } seconds ? DateTimeOffset.FromUnixTimeSeconds(seconds) : null;
        return new UsageSnapshot(
            new WindowUsage("Characters", limit > 0 ? Math.Min((double)used / limit * 100, 999) : 0, resets,
                resets is null ? TimeSpan.Zero : TimeSpan.FromDays(31), $"{Text.Count(used, culture)} / {Text.Count(limit, culture)} used"),
            null, sub.String("tier") is { } tier ? Text.Capitalised(tier) : "Free");
    }
}
