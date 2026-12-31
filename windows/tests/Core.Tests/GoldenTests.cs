using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Tokenomics.Core.Mapping;
using Xunit;

namespace Tokenomics.Core.Tests;

/// Checks C# against answers saved from the Mac code (T01). To refresh them, see
/// TokenomicsTests/GoldenExportTests.swift. Never edit the JSON by hand.
public class GoldenTests
{
    static readonly CultureInfo English = CultureInfo.GetCultureInfo("en-US");

    static JsonArray Cases(string file) => JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "golden", file + ".json")))!["cases"]!.AsArray();
    static DateTimeOffset Date(JsonNode? n) => DateTimeOffset.UnixEpoch.AddTicks((long)Math.Round(n!.GetValue<double>() * TimeSpan.TicksPerSecond));
    static TimeZoneInfo Zone(JsonNode c) => TimeZoneInfo.FindSystemTimeZoneById(c["timeZone"]!.GetValue<string>());
    static string Str(JsonNode c, string key) => c[key]!.GetValue<string>();

    static JsonNode? Dump(DateTimeOffset? d) => d is { } v ? (v - DateTimeOffset.UnixEpoch).Ticks / (double)TimeSpan.TicksPerSecond : null;

    static JsonObject? Dump(WindowUsage? w) => w is null ? null : new()
    {
        ["label"] = w.Label, ["utilization"] = w.Utilization, ["resetsAt"] = Dump(w.ResetsAt), ["windowDuration"] = w.Duration.TotalSeconds,
        ["sublabelOverride"] = w.SublabelOverride, ["showsResetWithOverride"] = w.ShowsResetWithOverride,
    };

    static JsonObject Dump(UsageSnapshot s) => new()
    {
        ["shortWindow"] = Dump(s.ShortWindow), ["longWindow"] = Dump(s.LongWindow), ["planLabel"] = s.PlanLabel,
        ["extraUsage"] = s.ExtraUsage is not { } e ? null : new JsonObject
        {
            ["isEnabled"] = e.IsEnabled, ["monthlyLimitText"] = e.MonthlyLimitText, ["usedText"] = e.UsedText, ["utilization"] = e.Utilization,
        },
        ["creditsBalance"] = s.CreditsBalance, ["capturedAt"] = Dump(s.CapturedAt), ["estimated"] = s.Estimated,
        ["extraWindows"] = s.ExtraWindows is null ? null : new JsonArray([.. s.ExtraWindows.Select(Dump)]),
        ["usageCredits"] = s.UsageCredits is not { } c ? null : new JsonObject { ["used"] = c.Used, ["limit"] = c.Limit, ["currency"] = c.Currency },
    };

    /// Text must match exactly; numbers to a millionth, dates to a millisecond.
    static void Same(JsonNode? expected, JsonNode? actual, string path, List<string> wrong)
    {
        if (expected is JsonObject e && actual is JsonObject a)
        {
            foreach (var key in e.Select(p => p.Key).Union(a.Select(p => p.Key))) Same(e[key], a[key], $"{path}.{key}", wrong);
        }
        else if (expected is JsonArray ea && actual is JsonArray aa && ea.Count == aa.Count)
        {
            for (var i = 0; i < ea.Count; i++) Same(ea[i], aa[i], $"{path}[{i}]", wrong);
        }
        else if (expected?.GetValueKind() == JsonValueKind.Number && actual?.GetValueKind() == JsonValueKind.Number)
        {
            var tolerance = path.EndsWith("At") || path.EndsWith("Duration") ? 0.001 : 0.000001;
            var (x, y) = (double.Parse(expected.ToJsonString(), CultureInfo.InvariantCulture), double.Parse(actual.ToJsonString(), CultureInfo.InvariantCulture));
            if (Math.Abs(x - y) > tolerance) wrong.Add($"{path}: Mac {x}, Windows {y}");
        }
        else if (!JsonNode.DeepEquals(expected, actual)) wrong.Add($"{path}: Mac {expected?.ToJsonString() ?? "nothing"}, Windows {actual?.ToJsonString() ?? "nothing"}");
    }

    static void Check(string file, Action<JsonNode, string, List<string>> check)
    {
        var wrong = new List<string>();
        var cases = Cases(file);
        Assert.NotEmpty(cases);
        for (var i = 0; i < cases.Count; i++) check(cases[i]!, $"{file}[{cases[i]!["name"] ?? i}]", wrong);
        Assert.True(wrong.Count == 0, string.Join("\n", wrong.Take(40)));
    }

    static void CheckResponses(string file, Func<string, JsonNode, UsageSnapshot> map) => Check(file, (c, at, wrong) =>
    {
        if (c["fails"] is not null) Assert.Throws<UnreadableUsageException>(() => map(Str(c, "input"), c));
        else Same(c["expected"], Dump(map(Str(c, "input"), c)), at, wrong);
    });

    [Fact] public void Claude() => CheckResponses("claude", (json, _) => ClaudeUsage.Map(json));
    [Fact] public void Codex() => CheckResponses("codex", (json, c) => CodexUsage.Map(json, Date(c["now"])));
    [Fact] public void Copilot() => CheckResponses("copilot", (json, c) => CopilotUsage.Map(json, Zone(c), English));
    [Fact] public void Cursor() => CheckResponses("cursor", (json, _) => CursorUsage.Map(json));
    [Fact] public void GrokBot() => CheckResponses("grok-bot", (json, _) => CursorUsage.MapGrokBot(json));

    [Fact] public void ElevenLabs() => CheckResponses("elevenlabs", (json, _) => ElevenLabsUsage.Map(json, English));

    [Fact]
    public void CursorUnified() => Check("cursor-unified", (c, at, wrong) =>
    {
        Assert.True(CursorUsage.IsUnified(Str(c, "summary")));
        Same(c["expected"], Dump(CursorUsage.MapUnified(Str(c, "summary"), Str(c, "usage"), c["plan"]?.GetValue<string>())), at, wrong);
    });

    [Fact]
    public void GeminiCli() => Check("gemini-cli", (c, at, wrong) => Same(c["expected"], Dump(GeminiCliUsage.Map(
        c["files"]!.AsArray().Select(f => f!.GetValue<string>()), Enum.Parse<GeminiPlan>(Str(c, "plan"), ignoreCase: true), Date(c["now"]), English)), at, wrong));

    [Fact]
    public void Names() => Check("providers", (c, at, wrong) =>
    {
        var p = Providers.FromKey(Str(c, "id"))!.Value.Info();
        var b = p.Brand.Info();
        Same(c, new JsonObject
        {
            ["id"] = p.Key, ["displayName"] = p.DisplayName, ["tabLabel"] = p.TabLabel, ["shortLabel"] = p.ShortLabel, ["poolLabel"] = p.PoolLabel,
            ["brand"] = b.Key, ["brandName"] = b.DisplayName, ["companyTitle"] = b.CompanyTitle,
            ["brandPools"] = new JsonArray([.. b.Pools.Select(x => (JsonNode)x.Info().Key)]),
        }, at, wrong);
    });

    [Fact]
    public void DefaultOrderAndTablesLineUp()
    {
        Assert.Equal(Cases("providers").Select(c => Str(c!, "id")), Providers.All.Select(p => p.Key));
        Assert.Equal(Enum.GetValues<ProviderId>(), Providers.All.Select(p => p.Id));
        Assert.Equal(Enum.GetValues<BrandId>(), Brands.All.Select(b => b.Id));
    }

    [Fact]
    public void Order() => Check("order", (c, at, wrong) =>
    {
        string[] List(string key) => [.. c[key]!.AsArray().Select(n => n!.GetValue<string>())];
        Assert.Equal(List("applied"), ProviderOrder.ApplyIncoming(List("incoming"), List("current")));
        Assert.Equal(List("effective"), ProviderOrder.Effective(List("incoming").Select(Providers.FromKey).OfType<ProviderId>()).Select(p => p.Info().Key));
    });

    [Fact]
    public void ResetText() => Check("reset-text", (c, at, wrong) =>
    {
        var (now, zone) = (Date(c["now"]), Zone(c));
        var w = new WindowUsage("x", 42, Date(c["resetsAt"]), TimeSpan.FromSeconds(c["windowDuration"]!.GetValue<double>()));
        at += $"({c["timeZone"]}, in {(w.ResetsAt - now)!.Value.TotalSeconds}s)";
        Same(c["text"], w.ResetText(now, zone, English), at, wrong);
        Same(c["textWithOverride"], (w with { SublabelOverride = "3 / 1,500 used", ShowsResetWithOverride = true }).ResetText(now, zone, English), at, wrong);
        Same(c["widgetText"], w.ShortResetText(now, zone, English), at, wrong);
        Same(c["pace"], w.Pace(now), at, wrong);
    });

    [Fact]
    public void ClearedResets() => Check("cleared-resets", (c, at, wrong) =>
    {
        var w = c["window"]!;
        var window = new WindowUsage(Str(w, "label"), w["utilization"]!.GetValue<double>(), Date(w["resetsAt"]), TimeSpan.FromSeconds(w["windowDuration"]!.GetValue<double>()));
        Same(c["cleared"], Dump(window.ClearedIfReset(Date(c["now"]), c["readAt"] is { } r ? Date(r) : null)), at, wrong);
    });

    [Fact]
    public void Balances() => Check("balances", (c, at, wrong) =>
    {
        var (now, zone, history, balance) = (Date(c["now"]), Zone(c), new BalanceHistory(), 0.0);
        foreach (var r in c["readings"]!.AsArray()) history = history.Recording(balance = r!["balance"]!.GetValue<double>(), Date(r["at"]), zone);
        Same(c["averageDaily"], history.AverageDaily(7, now, zone), at + ".averageDaily", wrong);
        // With no run-out date the Mac measures the length to its year-4001 placeholder. It's never
        // shown and gives no pace, so only then is the length left out of the comparison.
        foreach (var pool in new[] { "runway", "stability" })
            if (c[pool]!["shortWindow"]!["resetsAt"] is null) c[pool]!["shortWindow"]!["windowDuration"] = 86_400;
        Same(c["runway"], Dump(BalanceUsage.MapRunway(balance, history, now, zone, English)), at + ".runway", wrong);
        Same(c["stability"], Dump(BalanceUsage.MapStability(balance, history, now, zone)), at + ".stability", wrong);
    });

    [Fact]
    public void BrowserReadings() => Check("web-pools", (c, at, wrong) =>
    {
        var (now, id) = (Date(c["now"]), Providers.FromKey(Str(c, "provider"))!.Value);
        var reading = new WebReading(Str(c, "provider"), Date(c["capturedAt"]), id == ProviderId.ChatGpt ? true : null,
            new("Session", 0.425, Date(c["shortResetsAt"]), TimeSpan.FromHours(5)), new("Weekly", 12, Date(c["longResetsAt"]), TimeSpan.FromDays(7), "x"),
            id == ProviderId.Suno ? "" : "Plus");
        Same(c["live"], WebPools.IsLive(reading, id, now), at + ".live", wrong);
        Same(c["usable"], WebPools.IsUsable(reading, id, now), at + ".usable", wrong);
        Same(c["planLabel"], WebPools.PlanLabel(reading), at + ".planLabel", wrong);
        Same(c["expected"], Dump(WebPools.Map(reading, id, now)), at, wrong);
    });

    /// Expected values come from C's printf, which Swift uses.
    [Theory]
    [InlineData(780.25, 1, "780.2")]
    [InlineData(780.75, 1, "780.8")]
    [InlineData(0.05, 1, "0.1")]
    [InlineData(0.125, 2, "0.12")]
    [InlineData(2.5, 0, "2")]
    [InlineData(3.5, 0, "4")]
    [InlineData(2.675, 1, "2.7")]
    public void DecimalsRoundLikeTheMac(double value, int digits, string expected) => Assert.Equal(expected, Text.Fixed(value, digits));
}
