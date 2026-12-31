using System.Globalization;
using System.Text.Json;

namespace Tokenomics.Core;

/// A provider answered with something we can't read.
public sealed class UnreadableUsageException(string message, Exception? inner = null) : Exception(message, inner);

/// Reads provider responses field by field. Missing and null are the same; a value of the
/// wrong type is an error, except in the Flexible readers.
static class Json
{
    public static JsonElement Parse(string json)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            return document.RootElement.Clone();
        }
        catch (JsonException e) { throw new UnreadableUsageException("Not JSON", e); }
    }

    public static JsonElement? Get(this JsonElement? parent, string name) => parent?.Get(name);

    public static JsonElement? Get(this JsonElement parent, string name) =>
        parent.ValueKind == JsonValueKind.Object && parent.TryGetProperty(name, out var value) && value.ValueKind != JsonValueKind.Null
            ? value : null;

    static T? Read<T>(JsonElement? parent, string name, Func<JsonElement, T?> read) where T : struct
    {
        if (parent.Get(name) is not { } value) return null;
        return read(value) ?? throw new UnreadableUsageException($"Unexpected value for {name}");
    }

    public static double? Number(this JsonElement? parent, string name) =>
        Read<double>(parent, name, v => v.ValueKind == JsonValueKind.Number ? v.GetDouble() : null);

    /// Like Swift, accepts 100.0 as 100 but not 100.5.
    public static int? Integer(this JsonElement? parent, string name) =>
        Read<int>(parent, name, v => v.ValueKind == JsonValueKind.Number && v.GetDouble() is var d && d == Math.Truncate(d) && Math.Abs(d) <= int.MaxValue ? (int)d : null);

    public static bool? Flag(this JsonElement? parent, string name) =>
        Read<bool>(parent, name, v => v.ValueKind is JsonValueKind.True or JsonValueKind.False ? v.GetBoolean() : null);

    public static string? String(this JsonElement? parent, string name) => parent.Get(name) is not { } v ? null
        : v.ValueKind == JsonValueKind.String ? v.GetString() : throw new UnreadableUsageException($"Unexpected value for {name}");

    /// A number that may arrive as text ("3900"). Anything else counts as missing.
    public static double? FlexibleNumber(this JsonElement? parent, string name) => parent.Get(name) switch
    {
        { ValueKind: JsonValueKind.Number } v => v.GetDouble(),
        { ValueKind: JsonValueKind.String } v when double.TryParse(v.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var d) => d,
        _ => null,
    };

    public static bool? FlexibleFlag(this JsonElement? parent, string name) =>
        parent.Get(name) is { ValueKind: JsonValueKind.True or JsonValueKind.False } v ? v.GetBoolean() : null;

    /// Whole number, rounded; null when it can't be shown as one (infinite, NaN, absurdly large).
    public static long? Whole(double? value) =>
        value is { } v && double.IsFinite(v) && Math.Abs(v) < 1e12 ? (long)Math.Round(v, MidpointRounding.AwayFromZero) : null;

    public static DateTimeOffset? Date(string? text) =>
        text is not null && text.Contains('T') && DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var date)
            ? date : null;

    public static DateTimeOffset FromSeconds(double seconds) => DateTimeOffset.UnixEpoch.AddTicks((long)Math.Round(seconds * TimeSpan.TicksPerSecond));
}
