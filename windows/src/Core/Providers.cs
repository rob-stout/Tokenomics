namespace Tokenomics.Core;

/// Order here is the default order on screen.
public enum ProviderId
{
    Claude, Codex, Gemini, ChatGpt, GeminiConsumer, Copilot, Cursor, StableDiffusion, Midjourney,
    Leonardo, Runway, ElevenLabs, Suno, Udio, Grok, GrokBot, Perplexity,
}

public enum BrandId
{
    Anthropic, OpenAI, Google, Copilot, Cursor, Stability, Midjourney, Leonardo, Runway, ElevenLabs, Suno, Udio, Grok, Perplexity,
}

/// Key is the name used in settings and by the browser extension. PoolLabel is the name people see.
public sealed record ProviderInfo(ProviderId Id, string Key, string DisplayName, string TabLabel, string ShortLabel, string PoolLabel, BrandId Brand);

/// Pools are in display order: the web app first, then the command-line tool.
public sealed record BrandInfo(BrandId Id, string Key, string DisplayName, string CompanyTitle, IReadOnlyList<ProviderId> Pools);

public static class Providers
{
    public static readonly IReadOnlyList<ProviderInfo> All =
    [
        new(ProviderId.Claude, "claude", "Anthropic", "Claude", "C", "Claude", BrandId.Anthropic),
        new(ProviderId.Codex, "codex", "OpenAI", "OpenAI", "X", "Codex CLI", BrandId.OpenAI),
        new(ProviderId.Gemini, "gemini", "Google AI", "Google AI", "G", "Gemini CLI", BrandId.Google),
        new(ProviderId.ChatGpt, "chatgpt", "ChatGPT", "ChatGPT", "ChatGPT", "ChatGPT", BrandId.OpenAI),
        new(ProviderId.GeminiConsumer, "geminiConsumer", "Gemini", "Gemini", "Gw", "Gemini (app)", BrandId.Google),
        new(ProviderId.Copilot, "copilot", "GitHub Copilot", "Copilot", "P", "GitHub Copilot", BrandId.Copilot),
        new(ProviderId.Cursor, "cursor", "Cursor", "Cursor", "U", "Cursor", BrandId.Cursor),
        new(ProviderId.StableDiffusion, "stableDiffusion", "Stability AI", "Stability", "S", "Stability AI", BrandId.Stability),
        new(ProviderId.Midjourney, "midjourney", "Midjourney", "Midjourney", "M", "Midjourney", BrandId.Midjourney),
        new(ProviderId.Leonardo, "leonardo", "Leonardo", "Leonardo", "L", "Leonardo", BrandId.Leonardo),
        new(ProviderId.Runway, "runway", "Runway", "Runway", "R", "Runway", BrandId.Runway),
        new(ProviderId.ElevenLabs, "elevenlabs", "ElevenLabs", "ElevenLabs", "E", "ElevenLabs", BrandId.ElevenLabs),
        new(ProviderId.Suno, "suno", "Suno", "Suno", "N", "Suno", BrandId.Suno),
        new(ProviderId.Udio, "udio", "Udio", "Udio", "D", "Udio", BrandId.Udio),
        new(ProviderId.Grok, "grok", "Grok", "Grok", "K", "Grok", BrandId.Grok),
        new(ProviderId.GrokBot, "grokBot", "Grok Bot", "Grok Bot", "B", "Grok Bot", BrandId.Grok),
        new(ProviderId.Perplexity, "perplexity", "Perplexity", "Perplexity", "Q", "Perplexity", BrandId.Perplexity),
    ];

    static readonly Dictionary<string, ProviderId> byKey = All.ToDictionary(p => p.Key, p => p.Id);

    public static ProviderInfo Info(this ProviderId id) => All[(int)id];
    public static ProviderId? FromKey(string key) => byKey.TryGetValue(key, out var id) ? id : null;
}

public static class ProviderOrder
{
    /// The saved order, then any provider it doesn't mention in default order.
    public static IReadOnlyList<ProviderId> Effective(IEnumerable<ProviderId> stored) =>
        [.. stored.Concat(Providers.All.Select(p => p.Id)).Distinct()];

    /// Reorders only the ids both sides know, inside the places they already hold.
    /// The extension has the same rule in extension/src/provider-order.ts.
    public static IReadOnlyList<string> ApplyIncoming(IEnumerable<string> incoming, IReadOnlyList<string> current)
    {
        var shared = incoming.Where(current.Contains).Distinct().ToList();
        var next = new Queue<string>(shared);
        return [.. current.Select(id => shared.Contains(id) ? next.Dequeue() : id)];
    }
}

public static class Brands
{
    public static readonly IReadOnlyList<BrandInfo> All =
    [
        new(BrandId.Anthropic, "anthropic", "Claude", "Claude", [ProviderId.Claude]),
        new(BrandId.OpenAI, "openai", "ChatGPT", "ChatGPT & Codex", [ProviderId.ChatGpt, ProviderId.Codex]),
        new(BrandId.Google, "google", "Gemini", "Gemini", [ProviderId.GeminiConsumer, ProviderId.Gemini]),
        new(BrandId.Copilot, "copilot", "GitHub Copilot", "GitHub Copilot", [ProviderId.Copilot]),
        new(BrandId.Cursor, "cursor", "Cursor", "Cursor", [ProviderId.Cursor]),
        new(BrandId.Stability, "stability", "Stability AI", "Stability AI", [ProviderId.StableDiffusion]),
        new(BrandId.Midjourney, "midjourney", "Midjourney", "Midjourney", [ProviderId.Midjourney]),
        new(BrandId.Leonardo, "leonardo", "Leonardo", "Leonardo", [ProviderId.Leonardo]),
        new(BrandId.Runway, "runway", "Runway", "Runway", [ProviderId.Runway]),
        new(BrandId.ElevenLabs, "elevenlabs", "ElevenLabs", "ElevenLabs", [ProviderId.ElevenLabs]),
        new(BrandId.Suno, "suno", "Suno", "Suno", [ProviderId.Suno]),
        new(BrandId.Udio, "udio", "Udio", "Udio", [ProviderId.Udio]),
        new(BrandId.Grok, "grok", "Grok", "Grok", [ProviderId.Grok, ProviderId.GrokBot]),
        new(BrandId.Perplexity, "perplexity", "Perplexity", "Perplexity", [ProviderId.Perplexity]),
    ];

    public static BrandInfo Info(this BrandId id) => All[(int)id];
}
