# Tokenomics — Portfolio Log

Tokenomics is a macOS menu bar app that visualizes Claude Code API usage
as concentric rings, inspired by the Apple Watch Activity Rings. It polls
the Claude API and renders two rate-limit windows (5-hour and 7-day) as
live, animated arcs directly in the menu bar.

---

## 2026-03-04 — v2.2.2: Ring Description Redesign and Documentation Clarity

**Phase**: The Craft — language as UX, and the work of making multi-provider abstractions legible

**What I Did**: Rewrote how the app explains itself — About view, README, and inline copy — to accurately describe rings that mean structurally different things across three providers. Added a Legal section to the About view with Privacy Policy and License links. Shipped formal legal and supporting documentation (PRIVACY.md, overhauled LICENSE). Released as v2.2.2.

**Why It Matters**: When you support three providers, the ring metaphor that was self-evident for Claude becomes genuinely ambiguous. The outer ring is the 7-day window for Claude, the model context window for Codex, and the daily request cap for Gemini. Calling it the "7-day ring" in the About view is accurate for one provider and wrong for two others. The solution was not a per-provider table in the About view — a 320pt popover is the wrong surface for a lookup table — but behavioral language that holds true regardless of provider: "nearest limit" (inner) and "broader context" (outer). Provider specifics follow as secondary reference. This is a content architecture decision disguised as copy editing.

**Key Decisions**:

1. **Behavioral description first, provider specifics second.** The inner ring is always "your most immediate constraint — the limit you're closest to hitting." The outer ring is always "the broader picture — a longer-horizon or secondary metric." Those definitions hold for Claude, Codex, and Gemini. Provider-specific details (5-hour rate limit, context window, daily requests) appear afterward as examples, not as the primary definition. This matches how users actually encounter the app: they learn what the rings *mean* first, then map that meaning onto whichever provider they're using. Reversing the order would require users to hold three rows of a table in their head before they understand the metaphor.

2. **Inner ring listed first in the legend.** The original legend described the outer ring before the inner ring, following the visual order of the rings from outside in. I flipped it: inner ring first, outer ring second. The reason: the inner ring is brighter, the percentage in the menu bar always reflects the inner ring, and it's the constraint users act on. The legend should follow the user's attention order, not the geometric order. Small change, correct reading sequence.

3. **Progressive disclosure between About view and README.** The 320pt About view teaches visual grammar (what rings mean behaviorally) and links to full documentation. The README carries the complete per-provider lookup table — same information architecture, different execution per surface. The About view is a primer; the README is a reference. Designing these as distinct surfaces with distinct jobs avoids cramming reference-level detail into an onboarding context.

4. **"Only shown on time-based windows" for the pace dot.** The original pace dot description implied it appeared everywhere. A Codex user would never see a dot on the context window ring and would assume something was broken. Added the caveat explicitly. The correct behavior was already in the code — this was copy catching up to implementation. A small distinction, but the kind that prevents a support question that begins "the dot disappeared."

5. **Gemini plan labeled as user-selected.** The Plan Badge description now distinguishes between Claude/Codex (auto-detected) and Gemini (user-set). Gemini's daily limits are estimates derived from the user's selected plan because Google enforces tokens-per-minute, not tokens-per-day. Surfacing this asymmetry in the UI copy prevents the confusion of a user asking why their Gemini numbers don't match their actual usage exactly. Honesty about the estimate is better UX than false precision.

6. **Legal section in About view as lightweight browser links.** Added Privacy Policy and License links that open in the default browser. The decision to link out rather than display inline was easy: a 320pt popover is the wrong container for legal documents. The right interaction pattern for utility popover apps — consistent with Fantastical, iStat Menus — is a link that takes you elsewhere. Also added the non-affiliation disclaimer ("Tokenomics is not affiliated with, endorsed by, or sponsored by Anthropic PBC, OpenAI Inc., or Google LLC.") as a small `caption2` string in the About footer — where it can be read once and ignored thereafter.

**What I Learned**: Writing copy for multi-provider UIs reveals information architecture problems that don't surface during implementation. The rings worked correctly in code for all three providers before this session. But the About view still described them in Claude-specific terms, which was accurate for the original single-provider design and wrong the moment Codex and Gemini shipped. The copy lagged the code by one release cycle — not because it was forgotten, but because the bug doesn't manifest at runtime. Treating copy as a first-class design artifact, not an afterthought, means reviewing it at the same time you review UI changes, not separately.

On the legal and strategy side: the source-available licensing decision deserves one sentence here. The value of Tokenomics as a portfolio artifact is design craft, not code IP. MIT would be more permissive, but source-available preserves monetization optionality for future paid tiers — a paid watch companion, a team plan — without blocking individual professional use. Keeping the repo public serves portfolio visibility. The license threads that needle.

**Artifacts to Capture**:
- Screenshot: About view showing the final ring legend order (Inner Ring first, Outer Ring second) with the Legal section visible at the bottom
- Screenshot: README "Menu Bar Icon Guide" section — the `inner / outer / track / dot` ASCII diagram with the per-provider table below it
- Side-by-side: old About view outer-ring-first order vs. new inner-ring-first order — shows the reasoning about attention sequence
- Code snippet: `AboutView.swift` lines 58–77 — the inner/outer ring `legendRow` definitions with their final copy; shows behavioral-first language pattern
- `docs/PRIVACY.md` — the formal privacy policy as a shipped artifact; relevant for any future App Store or enterprise deployment discussion

**Story Thread**: This entry belongs to "The Craft" arc — specifically the part of craft that deals with language rather than visuals. Every earlier craft pass in this project improved something visual or interactive: color variables, animation timing, progressive disclosure of settings. This pass improved the words. The About view is the app's onboarding surface — it's where a new user goes when the rings don't yet make sense. Getting the language right is not documentation work. It's UX work.

---

## 2026-03-09 — Widgets, IA Redesign, and Rate Limit Defense

**Phase**: The Craft — platform constraints, information architecture, and resilient data fetching

**What I Did**: Shipped a macOS WidgetKit extension with two configurable widget families, redesigned the app's information architecture by splitting "About Tokenomics" into two purpose-driven screens, and implemented a three-layer defense against Anthropic's OAuth rate limit bug. Each of these was driven by a distinct problem — discoverability, user intent mismatch, and silent data staleness — not by a feature roadmap.

**Why It Matters**: Widgets extend the app's core concept — ambient usage awareness — to the desktop surface users actually stare at between coding sessions. The IA redesign reflects a principle I use in product work constantly: content designed for two different user intents (confused vs. curious) cannot live comfortably on the same screen. And the rate limit defense demonstrates that graceful degradation is a design problem as much as an engineering one — the right question isn't "what do we show when the API fails?" but "how do we make the failure invisible to users who don't need to know about it?"

**Key Decisions**:

1. **File-based App Group storage over UserDefaults for widget data.** The main app is non-sandboxed (it reads credential files from `~/.claude/`, `~/.codex/`, `~/.gemini/`). Widget extensions must be sandboxed. `UserDefaults(suiteName:)` uses CFPreferences, which behaves unreliably when one process in a shared suite is sandboxed and one is not. The solution was file-based storage in the shared App Group container — the main app writes a JSON snapshot, the widget reads it. This is a more explicit contract than UserDefaults and sidesteps the CFPrefs sandbox boundary entirely. The trade-off: a small amount of serialization code that UserDefaults would have handled automatically. Worth it for the reliability.

2. **App sandbox entitlement required for widget gallery visibility.** This is undocumented. A widget extension that appears structurally correct — correct Info.plist, correct entitlements for App Group, correct widget timeline provider — will not appear in the macOS widget gallery if the `com.apple.security.app-sandbox` entitlement is absent. No error is surfaced; the widget simply doesn't show up. Discovering this required testing on a clean install, not a simulator. The fix is a one-line entitlements addition, but finding it cost time that better documentation would have prevented.

3. **"Smart" mode as a widget configuration option.** The widget's `AppIntent` lets users choose between Smart (worst-of-N utilization across all installed providers) or a specific provider (Claude, Codex, Gemini). This mirrors the menu bar's Smart vs. pin behavior. The key insight: a small widget has one number to show, and the worst-of-N utilization is the number that requires action. Defaulting to Smart means the widget is useful immediately after install, without configuration. The provider-specific options exist for users who want to watch a single tool.

4. **Split "About Tokenomics" into "How It Works" and "About Tokenomics."** The monolithic About screen was serving two different jobs simultaneously: (a) helping confused users understand the UI, and (b) telling the story of what the app is and who built it. Users in state (a) are scanning for a specific answer — they want a legend, a quick explanation of the ring metaphor, how data is fetched. Users in state (b) are reading a short narrative — they want identity, provenance, a link to learn more. Scanning and narrative reading are different cognitive modes, and combining them on one screen means neither job gets done well. The split was recommended by a designer agent and refined based on my input: keep the version number in the Quit row (it's utility context, not marketing), avoid "open source" language in favor of a direct portfolio link.

5. **Desktop Widgets explainer moved from Settings to How It Works.** The explainer for the macOS "access data from other apps" permission dialog was previously a paragraph of explanatory text living inside a Settings list of action rows — a clear affordance mismatch. Action rows prompt behavior; explanatory text teaches. Moving it to How It Works put it next to the other conceptual explanations (how rings work, how data is fetched), where a user who encounters the permission dialog will naturally look for context.

6. **Three-layer rate limit defense for Anthropic's OAuth endpoint.** Anthropic's usage endpoint has a known bug: approximately 5 requests per OAuth token before returning 429. The layered response: (a) proactive token refresh every ~22 hours, staying ahead of the per-token limit before hitting it; (b) reactive refresh on any 429 response as a recovery path; (c) cached data fallback with "Updated Xm ago" microcopy when both strategies fail. This is deliberate systems thinking — no single layer is sufficient, but together they make the failure invisible in normal use.

7. **"Updated Xm ago" as the stale data signal.** The original stale data indicator was "Rate limited · showing cached data" — accurate but alarming. It implies failure and invites the user to question whether the data is trustworthy. The replacement, an orange-tinted "Updated Xm ago" with a tooltip, communicates the same information without the negative frame. "Updated 4m ago" is how weather apps, dashboards, and news feeds handle stale data. It implies the system is working and gives the user a simple way to assess the data's age. Microcopy that informs without alarming is a design choice, not a euphemism.

**What I Learned**: The widget gallery discoverability bug (missing sandbox entitlement) is a good example of how platform constraints can be invisible until you test in the right context. Simulator testing wouldn't have caught it. This is a category of problem that shows up repeatedly in mobile and desktop platform work: the gap between "builds without error" and "works for users" is often a deployment-context issue, not a logic issue. The solution is always some version of testing in the most production-like environment available, earlier than feels necessary.

The IA split reinforced something I use in design work but don't always articulate cleanly: the right question for any screen or surface is "what is the user's intent when they arrive here?" Not "what information do we have?" Not "what do we want them to know?" When intent is well-defined, content organization becomes obvious. When intent is ambiguous or composite, the screen fights itself.

**Artifacts to Capture**:
- Screenshot: small widget in macOS widget gallery — ring showing worst-of-N utilization
- Screenshot: medium widget — multi-provider dashboard with all three providers visible
- Screenshot: widget configuration interface — Smart vs. specific provider AppIntent
- Screenshot: How It Works screen — legend, data fetching explanation, Desktop Widgets explainer
- Screenshot: About Tokenomics screen — identity narrative, Rob Stout portfolio link, Buy Me a Coffee
- Side-by-side: old monolithic About screen vs. the two new purpose-driven screens
- Screenshot: "Updated Xm ago" stale data indicator with orange tint vs. old "Rate limited" message
- Code snippet: App Group file-based storage write/read pattern — shows the explicit serialization contract that sidesteps the CFPrefs sandbox issue
- Code snippet: three-layer token refresh logic — proactive 22-hour refresh, reactive 429 handler, cached fallback
- Diagram: widget data flow — main app writes JSON to App Group container → widget extension reads on timeline refresh

**Story Thread**: This entry sits at the intersection of "The Build" and "The Craft" arcs. The widget extension is new surface area — the concept of ambient usage awareness now lives on the desktop, not just in the menu bar. The IA redesign and microcopy decisions are pure craft — small choices with measurable impact on how the app feels to someone who doesn't know how it works yet. The rate limit defense is engineering in service of design: the goal was never to handle a 429 correctly, it was to make the API's instability invisible to users who shouldn't have to think about it.

---

## 2026-03-09 — v2.2.6: Homebrew Cask Distribution

**Phase**: The Build — distribution strategy as a user experience decision

**What I Did**: Added a Homebrew Cask installer as a parallel distribution channel alongside the existing direct DMG download. Users who prefer the terminal can now install with `brew install --cask tokenomics` and receive the same signed, notarized binary as the DMG path.

**Why It Matters**: Distribution is a UX decision. The target users for Tokenomics are developers who spend their working day in the terminal — they installed Claude Code, Codex CLI, and Gemini CLI from the command line, they manage their tools with package managers, and they are mildly annoyed by anything that breaks that pattern. Offering only a DMG download is a small friction point that accumulates: find the GitHub release page, click download, open the DMG, drag to Applications, eject, dismiss Gatekeeper. For a developer, `brew install --cask tokenomics` followed by a return key is not a convenience — it is the expected path. Offering a Homebrew Cask is meeting your audience in their environment, not asking them to step into yours.

**Key Decision**: Support two distribution channels rather than consolidating on one. The trade-off is maintenance overhead — both the DMG and the Cask formula need to be updated on each release — against adoption friction for the primary user persona. The overhead is small (the Cask formula is a short file that references the same GitHub Release asset already being published) and the friction reduction is real. The correct answer for a developer tool targeting developers is to have both. A direct download link matters for discoverability (GitHub search, web search, landing pages). A Homebrew Cask matters for the moment of installation.

**What I Learned**: The decision exposed a broader principle: distribution channels are not fungible. Each channel carries its own trust signal and workflow affordances. A DMG on a GitHub release page signals "this is a real macOS app from a developer who knows the platform." A Homebrew Cask signals "this is a first-class developer tool that someone cared enough to package for the ecosystem I already use." The same binary, two different signals, two different adoption contexts. Thinking about distribution at the level of "who is the user and what is their workflow" rather than "what is the path of least effort for the developer" is the same kind of reasoning I apply to onboarding flows and settings screens. It just showed up here in a shell command.

**Artifacts to Capture**:
- The Homebrew Cask formula file — short, concrete artifact that makes the decision tangible
- README section showing both installation paths side by side (`brew install --cask` and DMG download) — shows that the decision was treated as a first-class UX choice, not a footnote
- Screenshot: GitHub Release page showing the DMG asset alongside a note about the Cask — illustrates the two-channel strategy visually

**Story Thread**: This entry belongs to "The Build" arc, but specifically the part of building that concerns how software reaches its users rather than how it works internally. Most solo developer projects treat distribution as an afterthought — ship the binary, post the link, done. Treating the install command as a product decision is what distinguishes a developer tool from a developer experiment.

---

## 2026-03-03 — v2.2.0: Multi-Provider Expansion (Gemini + Codex, Real Data)

**Phase**: The Build — shipping the multi-provider vision designed in the strategy doc

**What I Did**: Shipped full usage tracking for all three AI coding tools — Claude Code, Codex CLI, and Gemini CLI — in a single release. Gemini required parsing local session JSON files and implementing a plan-selection flow since Google's CLI exposes no API. Codex required reverse-engineering which signal to trust: the JSONL session files contain a rate_limit `used_percent` field that is always 0.0 (a confirmed CLI bug), while a separate `token_count` event accurately reflects the context window remaining — the same "95% left" figure the CLI shows in the terminal. Both providers feed the same `UsageProvider` protocol and render through the same `UsageBarView`, exactly as the multi-provider UX spec intended.

**Why It Matters**: The original case study narrative described a planned multi-provider architecture. This release proves the architecture was sound. The `UsageProvider` protocol, `ProviderUsageSnapshot` shape, and `sublabelOverride` field on `WindowUsage` absorbed three structurally different data sources — API polling, JSONL file parsing, and JSON session file traversal — without the view layer needing modification. Designing for future extensibility and then actually shipping the extension are two different claims. This makes them the same claim.

**Key Decisions**:

1. **Gemini: ask the user once, don't block on absence.** Google's Gemini CLI has no API to detect the user's plan tier. The options were: block the provider until the user configures it, use a hardcoded default, or ask once inline and then remember. I chose the third path. The `GeminiPlanSetupView` appears inline the first time a user selects the Gemini tab — it replaces the usage content without a modal sheet, preserving the popover geometry. The provider defaults to the Free plan in the background, so detection and basic counting begin immediately. The plan badge is tappable to change the selection at any time. This is the minimum friction path for a setting that most users will set once and never touch again.

2. **Codex: show context window, not rate limits.** The Codex JSONL rate limit `used_percent` field is always 0.0. Investigation confirmed this is a CLI-side bug — the value populates later in long sessions but starts at zero. The `token_count` event in the same JSONL files, however, accurately reports how many tokens are loaded into the context window versus the model's maximum. This is also the number the CLI itself shows users ("95% context remaining"). The decision: display what's accurate and useful, not what's technically labeled as a rate limit. The `shortWindow` bar shows context window fill with a sublabel formatted as "230.7K of 258.4K remaining" — specific, honest, and matches what the CLI shows.

3. **Single-pin mode replaces multi-pin.** The earlier design allowed pinning multiple providers to the menu bar simultaneously, each rendering its own ring set. In practice, `MenuBarExtra` has a hard width cap of roughly 80–100pt. Two ring sets plus labels overflows it. The fix was to replace multi-pin with radio-button behavior: you can pin exactly one provider, or let Smart mode (worst-of-N utilization) decide. The `DisplayModeMenuView` uses `pin.fill` to indicate a pinned state and `circle.circle` for Smart mode. Simpler mental model, same power, fits the constraint.

4. **`sublabelOverride` on `WindowUsage`.** The original `WindowUsage` struct computed its own sublabel from reset timestamps ("Resets in 4h 12m"). Gemini and Codex have different information to show: request counts, token counts, no meaningful reset time. Rather than making each provider subclass or wrap the view, I added an optional `sublabelOverride: String?` field to `WindowUsage`. If present, it replaces the computed reset string. The model layer computes the right string for each provider; the view layer doesn't know it exists. One field, no new protocol requirements, clean boundary.

5. **ISO 8601 fractional seconds — a silent failure.** The Gemini session files use timestamps like `2026-03-03T16:02:55.528Z`. Swift's default `.iso8601` `JSONDecoder.DateDecodingStrategy` does not handle fractional seconds. Every session file was failing to parse, silently, returning an empty array and showing 0 usage. The fix required a custom `DateDecodingStrategy` using `ISO8601DateFormatter` with `.withFractionalSeconds` option, plus a fallback for timestamps without fractions. The lesson: Swift's date parsing has an undocumented silent failure mode that produces plausible-looking zero data rather than an error. Zero is the worst kind of wrong.

6. **Terminal reuse via AppleScript.** The install and login flows previously opened `.command` files, which always spawn a new Terminal window. During a normal coding session this produces window clutter that feels like the app lost control of the user's desktop. Replaced with AppleScript `do script ... in front window`, which runs the command in the user's existing Terminal window when one is open. Falls back to `.command` file if the AppleScript fails. One small change, measurable reduction in perceived disruption.

7. **Source-available license.** Replaced MIT with a custom license: free to use and share with attribution, no commercial redistribution. Strategic reasoning: the repo needs to stay public for portfolio visibility and user trust (open source is a meaningful signal for macOS apps from an unknown developer), but MIT gives commercial actors a free pass to redistribute without credit. The custom license preserves public visibility while closing that gap.

**What I Learned**: The most important meta-lesson in this release is about token budget management. The `distribute.sh` script handles the entire build/sign/notarize/DMG/appcast pipeline in one command. During this session, every build was triggered via that script — no manual back-and-forth with the AI assistant to re-explain the build pipeline. The implication is broader than this project: when you're working with an AI coding assistant, the overhead of repetitive infrastructure commands burns tokens on logistics rather than logic. Automating release pipelines early is not just operational discipline — it is a force multiplier on the token budget you have for actual feature work. Identify the multi-step workflows that appear in every session. Script them. Do this before the features, not after.

On the Swift side: `.contentShape(Rectangle())` is essential for any SwiftUI button where only text is rendered — without it, only the glyphs are tappable. The `.id()` modifier on `providerContent` forces SwiftUI to destroy and recreate the view on tab switch, resetting `@State` animation values that would otherwise persist stale across providers. Neither of these is obvious from documentation; both caused real bugs before the fixes.

**Artifacts to Capture**:
- Screenshot: popover with all three provider tabs visible (Claude Code / Codex CLI / Gemini CLI)
- Screenshot: `GeminiPlanSetupView` inline — plan selector with limit summary below the picker
- Screenshot: Codex tab showing "Context Window" bar with "230.7K of 258.4K remaining" sublabel
- Screenshot: Gemini tab showing dual bars — "Requests Today" and "Tokens Today"
- Screenshot: `DisplayModeMenuView` open — Smart vs. pin options with checkmark/pin icon
- Code snippet: `GeminiProvider.geminiDateStrategy` — the custom date decoder with fractional seconds fallback
- Code snippet: `WindowUsage.sublabelOverride` field and `timeUntilReset` computed property — shows the escape hatch pattern
- Code snippet: `UsageViewModel.worstOfNUsage()` — five lines implementing the Worst-of-N menu bar logic
- Code snippet: `CodexProvider.parseLastSessionData` — JSONL tail-reading pattern with 16KB window
- Diagram: data flow for all three providers converging at `ProviderUsageSnapshot` → `PopoverView`

**Story Thread**: This entry completes "The Build" arc at the multi-provider scale. The strategy document written in late February described how this should work in theory: detect installed tools, normalize to a common data shape, render through a provider-agnostic view layer. This release shipped that theory as working, notarized, auto-updating software. The pace dot is now drawn for Gemini's token consumption. The rings in the menu bar reflect the most constrained of three providers. The architecture held.

---

## 2026-03-09 — Five Providers: Copilot, Cursor, and the Team Dashboard Vision

**Phase**: The Build — expanding the market, expanding the protocol

**What I Did**: Added GitHub Copilot and Cursor as fully tracked providers, bringing Tokenomics to five AI coding tools. Copilot auth piggybacks on the existing `gh` CLI token — no separate login required. Cursor reads its JWT directly from `state.vscdb`, Cursor's local SQLite database, and decodes the `sub` claim to build the session cookie the cursor.com API expects. Both providers conform to the existing `UsageProvider` protocol and render through the same view layer without modification.

**Why It Matters**: Copilot and Cursor are the most widely deployed AI coding tools in team and enterprise environments. Copilot has massive installed base with team and enterprise subscription tiers; Cursor is growing fast with its own billing model. Supporting both opens a monetization path I hadn't explicitly designed for earlier — engineering managers wanting cross-tool visibility across their org. A "team dashboard" feature that aggregates five provider snapshots per engineer doesn't require new infrastructure; it requires reaching the right breadth of tool support first. This release reaches that threshold.

**Key Decisions**:

1. **Zero-friction auth as a design principle.** The original Codex and Gemini integrations required users to navigate credential files or configure a plan. For Copilot, I made a deliberate choice to do no configuration work on the user's behalf — `gh auth token` gives you the token that's already in the system keyring. For Cursor, `sqlite3` against `state.vscdb` gives you the JWT that Cursor already stored. Neither integration asks the user for anything. The install-and-forget experience is not a feature; it is the reason a user doesn't uninstall the app in the first ten minutes. Every extra setup step is attrition.

2. **Cursor auth: reading a local SQLite DB via the CLI rather than linking libsqlite3.** Cursor stores its auth token in a VSCode-style `state.vscdb` file. Rather than linking `libsqlite3` (which adds a dependency and complicates the non-sandboxed entitlement surface), I shell out to `/usr/bin/sqlite3` — present on every Mac — with a targeted `SELECT` query. The JWT comes back as a plain string; a manual base64url decode extracts the `sub` claim. This is a trade-off: slightly more fragile than a library, but zero new dependencies and readable enough that any future maintainer understands the data source immediately.

3. **Copilot: PAT fallback for users who manually configured tokens before the `gh` CLI integration existed.** The `CopilotKeychainService` path checks for a stored PAT first. This is a compatibility shim — it costs two lines of logic and preserves behavior for anyone who had set up a token before the zero-friction path shipped. Removing it would have been a silent regression.

4. **`longWindow` made optional to handle single-metric providers.** Cursor tracks only premium requests per billing cycle — there is no second window. Making `longWindow: WindowUsage?` optional on `ProviderUsageSnapshot` let Cursor return a clean single-bar view without a protocol change or a dummy second bar. The optionality had been present from the multi-provider architecture; this release was the first time it was exercised for a provider with genuinely one meaningful metric.

**What I Learned**: The `gh auth token` approach for Copilot was not my first instinct — I initially started building a PAT entry flow before stepping back to ask whether that was necessary at all. It wasn't. When a user has already logged into the `gh` CLI to use GitHub Copilot, they have already done the authentication work. Building a second login for Tokenomics is asking them to do it twice. The right design question is always "what has the user already done that I can lean on?" not "what does my feature need?"

**Artifacts to Capture**:
- Screenshot: popover with all five provider tabs visible — Claude Code, Codex, Gemini, Copilot, Cursor
- Screenshot: Copilot tab showing chat/completions bars with "X / Y used" sublabel
- Screenshot: Cursor tab showing Premium Requests bar with billing cycle reset
- Code snippet: `CopilotProvider.readToken()` — the `gh auth token` subprocess call; shows the zero-friction auth pattern
- Code snippet: `CursorProvider.readAccessToken()` + `extractUserId(from:)` — SQLite query plus JWT decode; shows two-step local-auth-without-a-library approach

**Story Thread**: This entry extends "The Build" arc. The first three providers proved the architecture was extensible. These two prove it scales to the tools that matter in team environments — which is where the strategic value of Tokenomics sits if it ever becomes a paid product. Each new provider is not just a feature; it is a step toward a market position.

---

## 2026-03-09 — Provider Reorder, Visibility Controls, and Popover Width

**Phase**: The Craft — information density, personalization, and platform convention

**What I Did**: Added Cmd+drag tab reordering, per-provider visibility toggles (eye/eye.slash), and expanded the popover from 320px to 360px. The tab reordering went through three distinct design iterations before landing on the current implementation. The visibility toggle surfaces in the AI Connections screen — hidden providers still poll in the background, they just don't appear as tabs. Hidden state and tab order both persist across app restarts.

**Why It Matters**: With five providers, the popover needs to be configurable. A user who only uses Claude Code and Cursor shouldn't see three other tabs taking up cognitive space. A user who switches between Copilot at work and Claude Code at home has a different preferred order than someone using all five simultaneously. Personalization at this level is not a nice-to-have — it is the difference between an app that fits your workflow and one that insists you adapt to it.

**Key Decisions**:

1. **Cmd+drag for tab reordering, matching macOS menu bar conventions.** The design process here went through three stages. First attempt: SwiftUI's `.onDrag` / `.onDrop` API — standard drag-and-drop that works well in list views but fails in popovers because SwiftUI's drop target detection doesn't fire correctly inside a floating panel. Second attempt: arrow buttons (left/right) on each tab — technically functional but visually noisy and slow to use for anyone reordering more than one item. Third attempt: a custom `DragGesture` gated on `NSEvent.modifierFlags.contains(.command)` — Cmd+drag, exactly like reordering macOS menu bar items. The modifier gate was key: it distinguishes a reorder intent from a normal left-right scroll, and it matches the macOS muscle memory that developers already have.

2. **Eye/eye.slash toggle for visibility, not destructive removal.** The initial mental model I considered was a "remove provider" action — tap to remove, add it back from a list elsewhere. That model creates asymmetry: the action to hide is quick, but the action to restore requires navigation. The toggle model (eye = visible, eye.slash = hidden) is reversible in a single tap from the same screen. It also means the provider keeps polling in the background, which matters: when a user re-enables a tab, they see current data immediately rather than waiting for the first poll to complete.

3. **360px over 320px.** Five provider tabs at 320px required either extremely compact tab labels or a scrolling tab bar — both of which hurt scannability. At 360px, five short labels ("Claude," "Codex," "Gemini," "Copilot," "Cursor") fit comfortably with enough padding that each tab target is confident to tap. This is a straightforward layout math decision made in the context of an actual test with all five providers visible; the problem was obvious the moment I saw it in practice.

4. **Hidden providers continue polling.** This was a deliberate systems decision: if a hidden provider's data goes stale while hidden, the moment a user re-enables it they'll see a timestamp from whenever it was last shown. That's a worse experience than displaying fresh data on reveal. The background polling cost is negligible — file reads for Codex/Gemini/Cursor, a lightweight API call every five minutes for Claude and Copilot.

**What I Learned**: The drag-and-drop design iteration was a good reminder that platform APIs are not interchangeable. SwiftUI's drag-and-drop is built for list views and document-model apps. For a floating popover where you want lightweight, gesture-based reordering, it's the wrong tool. Reaching for `DragGesture` with a manual modifier check was more work, but it produced behavior that feels right rather than behavior that works. Matching platform conventions (Cmd+drag for menu bar reordering) is not just an aesthetic choice — it reduces the user's learning curve to zero.

**Artifacts to Capture**:
- Screenshot: AI Connections view with eye/eye.slash controls and "Cmd+drag to reorder" hint text
- Screenshot: Providers view showing a tab being dragged (scale/shadow state on the dragged tab)
- Before/after: 320px popover with five tabs vs. 360px — shows why the width increase was necessary
- Code snippet: `ProviderTabView` drag gesture — the `NSEvent.modifierFlags.contains(.command)` gate plus frame-tracking via `GeometryReader`; illustrates the platform-convention-first approach

**Story Thread**: This entry belongs to "The Craft" arc, specifically the part where craft means making a technically functional feature feel right rather than just work. The three-iteration path to Cmd+drag is a clean example of how design decisions that look simple from the outside often require multiple failed attempts before landing on the solution that fits.

---

## 2026-03-09 — Settings Redesign: Information Architecture at 360pt

**Phase**: The Craft — information architecture, visual hierarchy, and scalable structure

**What I Did**: Redesigned the Settings view from a flat eight-item list to a two-section grouped layout ("Preferences" and "Learn") with SF Symbol icons on each row and a condensed action footer. Produced four HTML mockups (Options A–D) to explore different organizational approaches before committing to implementation. Chose Option A — grouped sections with section labels — for its scalability properties.

**Why It Matters**: Flat lists scale poorly. At eight items, the Settings view was already showing the strain — items of very different types (a toggle, navigation rows, a destructive action, informational links) sat at the same visual weight with no grouping signal. Adding a ninth or tenth item to a flat list doesn't make the structure worse in a discrete step; it makes it worse continuously, until a user scanning the list can't predict where a given item lives. Grouped sections with labeled headers solve this at two levels. First, **mental model**: "Preferences" and "Learn" give users a clear cognitive frame — they know where to look before they start scanning. A user who wants to change behavior looks in Preferences; a user who wants to understand the app looks in Learn. Second, **scalability**: a future "Advanced" or "Account" section has a home that doesn't require reorganizing what already exists.

**Key Decisions**:

1. **Produced four explicit design options before choosing one.** Options A–D each explored a different organizational principle: A used section labels (the final choice), B used icon-only differentiation without section headers, C grouped by frequency of use (frequent vs. occasional), D separated destructive actions into their own zone. The exercise mattered not because the options were dramatically different, but because writing out four distinct rationales forces you to articulate what you're actually optimizing for. It also creates a decision record — if someone asks in six months why the settings are organized this way, there's a documented answer.

2. **Option A over B, C, and D because of scalability, not aesthetics.** Option B (icons without section labels) was visually cleaner but relied entirely on icon legibility to communicate grouping — a single ambiguous icon breaks the system. Option C (by frequency) required predicting which settings users access most, which varies by user. Option D (destructive zone isolation) over-engineered a problem that doesn't exist yet — there is currently one destructive-ish action (Quit) and it is not confusing. Option A's section labels create addressable space for future items without touching existing structure: a future "Providers" section, a future "Advanced" section, a future "Account" section can all be added by appending a section, not by reorganizing.

3. **Footer condensed to two inline elements: Check for Updates and Quit with version number.** The original footer had three rows of varying weight. The redesigned footer treats these as secondary actions that live below the list — they're not settings, they're app-level commands. Putting them in a single horizontal row reduces their visual weight appropriately. The version number (`v2.x.x`) moved to sit next to Quit as a subtle annotation — it answers "what version am I on?" without requiring a dedicated row.

4. **SF Symbol icons added to every row — communicate without language.** Icons serve three purposes. First, **visual scanning**: they break the monotony of an all-text list and give the eye anchor points, reducing cognitive load per row. Second, **structural signaling**: the icon + label + trailing control pattern is consistent throughout — icons signal "this is a navigable row" vs. "this is a toggle" without requiring the user to read the label first. Third, **platform alignment**: this is the same pattern used by macOS Sequoia System Settings and iOS Settings, so users arrive with existing muscle memory. The specific icon choices were intentional — `bell` for Notifications, `ladybug` for Report Bugs, `arrow.triangle.2.circlepath` for Check for Updates, `circle.grid.2x2` for AI Connections — each chosen to be immediately recognizable without a label, aligning with macOS 26's continued investment in SF Symbols as a first-class design language.

**What I Learned**: The four-option mockup process is something I do naturally in visual design work but hadn't applied rigorously to a small utility screen before. The instinct at this scale is to just implement the first reasonable solution. But generating alternatives, even for a settings view most users will visit once, forces a level of intentionality that tends to produce better outcomes. Option A would have been the answer either way; having Options B, C, and D makes the reasoning behind it explicit rather than implicit.

**Artifacts to Capture**:
- Screenshot: redesigned Settings view — grouped sections, icons, condensed footer
- Before/after: flat eight-item Settings list vs. the two-section grouped layout
- The four HTML mockup files (A–D) as a process artifact — shows the deliberate exploration before commitment
- Code snippet: `sectionLabel()` helper and `settingsNavRow()` helper from `PopoverView.swift` — shows the reusable patterns that make the grouped layout extensible

**Story Thread**: This entry belongs to "The Craft" arc. The settings screen is the least glamorous surface in any utility app, and it's also the one that most clearly reveals whether the designer thinks about structure or just about content. Grouped sections with labeled headers is a solution to a scaling problem, not a visual preference. That distinction — designing for the system's future state, not just its current state — is what separates information architecture from decoration.

---

## 2026-03-09 — Signing Fix: The App Group Entitlement Bug

**Phase**: The Build — platform constraints and silent failure modes

**What I Did**: Switched debug builds from the personal Apple Developer team (VJKRVGGNXV) to the program team (RPDDQP7KZ5) in `project.yml`. Both debug and release configurations now use the same team. The symptom that surfaced the bug: widgets were not receiving updated data from the main app — the shared App Group container was silently not shared.

**Why It Matters**: This is a non-obvious platform constraint worth documenting precisely because it produces no error. The app builds. It runs. The widget builds. It runs. The data just doesn't flow between them. When two processes claim to share an App Group but are signed with different team IDs, macOS silently treats them as separate sandboxes — the entitlement key is the same string, but the resolved container path is different for each team. The result is that the main app writes to one location and the widget reads from another, both successfully, producing stale zero data in the widget with no log output to indicate why.

**Key Decision**: The correct fix is to standardize on the program team for all configurations, not to create a special-case path for widgets. Using VJKRVGGNXV for debug was a holdover from the single-target era when the personal team was sufficient for local testing. Once a widget extension with App Group sharing entered the picture, that assumption broke silently. Aligning both configs on RPDDQP7KZ5 means debug and release builds behave identically with respect to entitlements — the behavior tested during development is the behavior that ships.

**What I Learned**: The category of bug here is "correct configuration, wrong scope." The App Group entitlement was correctly declared in both targets. The team ID was correctly set for the release configuration. The error was the assumption that a debug-only configuration difference could be isolated from a cross-process data-sharing feature. It could not. The lesson extends beyond this specific case: any feature that relies on inter-process communication — App Groups, XPC services, iCloud containers — requires both the debug and release configurations to use the same identity. Testing one and shipping the other is not testing the feature at all.

**Artifacts to Capture**:
- `project.yml` snippet showing both debug and release using `DEVELOPMENT_TEAM: RPDDQP7KZ5` — the fix is two lines but the reasoning is the artifact
- Note on what the symptom looked like vs. what the root cause was — useful for any portfolio discussion about debugging process

**Story Thread**: This entry belongs to "The Build" arc, specifically the part that deals with platform constraints that aren't documented as constraints. The widget data flow worked correctly in every other respect — the JSON was being serialized, the timeline was refreshing, the views were rendering. The signing mismatch was invisible at every layer except the one that mattered: the user's widget showed the wrong numbers. Finding it required reasoning about the macOS sandbox boundary rather than reading an error message.

---

## 2026-02-27 — Case Study Narrative: Documenting the Full Arc

**Phase**: The Reflection — making the work legible to the outside world

**What I Did**: Conducted a full retrospective documentation pass across the
entire Tokenomics project — codebase, git history, portfolio log, LinkedIn post
drafts, and the multi-provider UX strategy document. Produced a comprehensive
case study narrative at `docs/case-study-narrative.md` that structures the
project as a portfolio story with five defined arcs: Problem, Approach, Build,
Craft, Reflection.

**Why It Matters**: Building is one skill. Making the thinking behind the build
legible to someone who wasn't in the room is a different skill, and it's the
one that matters for job searching. The code, the design decisions, and the
iteration story all exist in the codebase — but scattered across source files,
commit messages, and log entries, they don't tell a story on their own. The
narrative assembles them into a coherent arc that a recruiter or design leader
can read in five minutes and understand what kind of designer and builder Rob
is.

**Key Decision**: Organized the narrative around five post-level angles (Builder
Story, Craft Story, Technical Story, Strategy Story, Iteration Story) rather
than one unified narrative. The reasoning: different audiences at different
companies need different entry points. A design leader at Anthropic cares about
the strategic multi-provider thinking. A startup founder cares about the
build-and-ship story. A fellow designer cares about the craft decisions. One
document serves all five by separating the source narrative from the delivery
angle — the social and marketing agents can choose the framing without
duplicating the research.

**What I Learned**: The most compelling portfolio moments are not the ones that
went smoothly — they're the ones that reveal judgment under constraint. The
self-healing OAuth retry, the "Resets today" copy fix, and the pace dot
disappearing-due-to-negative-elapsed-time bug are each small, but each reveals
a different dimension of how Rob thinks: infrastructure thinking, copy precision,
and mathematical edge-case analysis. A portfolio that only shows polished
outcomes doesn't show thinking. Showing what broke and how it was reasoned
through is more valuable.

**Artifacts to Capture**:
- `docs/case-study-narrative.md` — the primary source document for all
  downstream portfolio and social content
- The five "Suggested LinkedIn Post Angles" in the narrative — each is a
  discrete post brief that a social agent can execute independently
- The "Quotes Worth Pulling" section — these are exact lines from the codebase
  and portfolio log that can be used verbatim in portfolio annotations

**Story Thread**: This entry closes "The Reflection" arc at the v1.x stage. The
project is documented. The thinking is preserved. The story can now be told to
people who weren't there — which is, ultimately, what a portfolio is for.

---

## 2026-02-25 — Quality Pass: From Working Software to Shippable Product

**Phase**: The Craft — polish, consistency, and production readiness

**What I Did**: Ran a senior code review against the full codebase, then
systematically addressed every finding across three dimensions: visual
design, interaction quality, and engineering hygiene. The result was not
a single new feature but a coordinated set of improvements that moved the
app from "functional prototype" to something I'd be comfortable putting a
version number on.

**Why It Matters**: There's a meaningful gap between software that works
and software that's ready to ship. This session was about closing that
gap — treating the app the way I'd treat a design file before a client
handoff: consistent, legible, with nothing left unresolved. The discipline
of doing this pass before adding more features is itself a design decision.

**Key Decisions**:

1. **Removed color-shifting from the usage bars.** The original bars
changed from gray to orange to red as utilization climbed — the same
semantic logic as the menu bar rings. But the bars already communicate
state through fill amount. Adding a simultaneous color shift introduced a
second signal competing for attention without adding information. I cut it.
One visual variable (fill) is cleaner than two (fill + hue). The bar fill
color is now `Color.white.opacity(0.5)` — arrived at through four
iterations (0.9 → 0.7 → 0.6 → 0.5) — which sits more naturally inside
the vibrancy-backed popover than any semantic gray.

2. **Added the pace indicator to the usage bars.** The menu bar rings
already had pace dots showing "where ideal even usage would be at this
moment." The dropdown bars didn't. That inconsistency would confuse anyone
who understood the ring metaphor and then opened the panel. A solid white
circle the same diameter as the bar height now appears at the pace
position on each bar, using the same mathematical definition as the ring
dots (`elapsed / totalWindow`). Parity between surfaces is not
cosmetic — it's conceptual integrity.

3. **Animated bar fill on popover open.** Both bars animate from empty to
their live value over a fixed 0.5s ease-out every time the popover opens.
The key constraint was using a fixed duration for both bars rather than
per-value timing — so a bar at 30% and a bar at 80% finish at the same
moment. This required deliberately animating from 0 on `onAppear` and
resetting to 0 on `onDisappear` so the animation replays on every open.
Several intermediate approaches failed: one caused the animation to bleed
into the whole popover, another didn't replay. The final implementation is
twelve lines and no SwiftUI hacks.

4. **Settings behind a gear icon.** Launch at Login, Check for Updates,
About, and Quit were visible by default in an earlier version. The
designer in me knew this was wrong: these are secondary actions that
should not compete with the primary content (usage data). I moved all of
them behind a collapsible section triggered by a gear icon in the footer.
This follows the exact pattern used by Fantastical, Bartender, and iStat
Menus. The popover is shorter and calmer by default; power users find what
they need where they expect it.

5. **About page as a UI legend, not just credits.** The About view
explains every visual element in the app: what the outer ring means, what
the inner ring means, what pace dots are, what the white bar dot means,
what the plan badge indicates, what extra usage is. This was a deliberate
choice to lower the learning curve without burdening the main UI with
explanatory text. The About view replaces the main popover content
inline — no sheet, no separate window — so the corner rounding and window
geometry stay identical.

6. **Polling moved to app launch.** Previously the app fetched data on
first popover open. That meant clicking the menu bar icon showed empty
rings for a moment before data appeared. Moving `startPolling()` to
`MenuBarLabel.onAppear` means the rings are live before the user ever
opens the panel.

**What I Learned**: The `UsageState.color` property started as a model
concern (`UsageData.swift`) and I moved it to a view extension
(`UsageBarView.swift`). That sounds mechanical, but it surfaces something
real: the model doesn't need to know how it's displayed. When model and
view concerns are cleanly separated, removing the color-shifting behavior
later was a one-file change with no ripple effects. Architecture reflects
design intent.

On the auto-update side: integrating Sparkle via Swift Package Manager was
the first time I built a full software distribution pipeline — EdDSA key
generation, code signing, notarization, DMG creation, appcast XML
generation, and hosting on GitHub. The pipeline is encapsulated in a
`distribute.sh` script so future releases are a single command. This is
the kind of infrastructure a solo developer has to build once and never
think about again.

**Artifacts to Capture**:
- Screenshot: menu bar in multiple states (loading, live data, error,
  unauthenticated) — shows contextual icon and tooltip behavior
- Screenshot: popover closed/default state vs. settings expanded — shows
  the progressive disclosure before/after
- Screenshot: About view with the full UI legend
- Screenshot: usage bars with pace indicator dot vs. without (before/after)
- Code snippet: `UsageBarView.swift` — the `onAppear`/`onDisappear`
  animation reset pattern is a clean, non-obvious SwiftUI technique
  worth preserving
- Code snippet: `AppError.swift` — the `unexpectedError` case and the
  distinction between network errors and truly unexpected failures shows
  the level of care in error messaging
- Diagram: data flow from `MenuBarLabel.onAppear` → `startPolling()` →
  `PollingService` → `fetchUsage()` → `UsageViewModel` → `MenuBarLabel` +
  `PopoverView` — shows the clean separation of concerns

**Story Thread**: This session belongs to "The Craft" arc — the point in
a project where the big decisions are made and what remains is the
discipline to do every small thing right. Every change here was in service
of one of three principles: visual consistency (pace dot parity, bar fill
color), cognitive load reduction (no competing color signal, settings
hidden), or production readiness (Sparkle, clean architecture, honest
error messages). None of them are dramatic. Together they make the
difference between a side project and a product.

---

## 2026-02-25 — v1.1: Shipped

**Phase**: The Build meets The Craft — from working prototype to production release

**What I Did**: Shipped Tokenomics v1.1 as a signed, notarized, publicly distributed macOS app with Sparkle auto-update support. The release is live at https://github.com/rob-stout/Tokenomics/releases/tag/v1.1. v1.0 users receive an in-app update prompt and can upgrade without visiting GitHub. The full pipeline — build, sign, notarize, DMG, sign DMG, notarize DMG, generate Sparkle appcast, publish GitHub Release — ran end-to-end in a single session.

**Why It Matters**: Shipping is a design decision. Many side projects reach "functional" and stop there. Publishing a notarized binary with a working update channel means accepting a higher bar: the app has to behave correctly on any user's machine, not just mine. That bar changes how you write error handling, how you structure settings, and what you consider "done." This release closes the gap between a prototype I can demo and a product I can point strangers to.

**Key Decisions**:

1. **Sparkle over manual GitHub releases as the update mechanism.** The alternative was telling users to re-download from GitHub. Sparkle puts the update in front of the user without requiring any deliberate action. The cost is one-time infrastructure: EdDSA key generation, appcast XML, a stable hosted URL. Once built, the cost of future releases drops to a single script invocation. The asymmetry — high setup cost, near-zero marginal cost per release — makes it the correct choice for any app expecting more than one version.

2. **`distribute.sh` as the release artifact.** The distribution pipeline has eight distinct stages with notarization polling between them. Manual execution invites mistakes. Encapsulating the full pipeline in a shell script makes the release process reproducible, auditable, and fast. It also means anyone who forks the project can ship from day one without re-learning the macOS notarization dance.

3. **Eliminated all force-unwrap crash risks before shipping.** The pre-release audit identified Swift force-unwraps that could crash on edge-case data. These were resolved before v1.1 went out. Publishing software with known crash vectors prioritizes developer convenience over user experience. Removing them was non-negotiable.

**What I Learned**: The macOS notarization process introduces a multi-minute wait you cannot shortcut. The `distribute.sh` script polls for notarization status automatically using `xcrun notarytool wait`, which makes the wait invisible. Small operational detail; meaningfully better release experience than manual re-checking.

Sparkle's appcast format is documented but its failure modes are not. Getting the `sparkle:edSignature`, `length`, and URL fields exactly right in the appcast XML required iteration. The working appcast is now in version control, which means the next release starts from a known-good template rather than from scratch.

**v1.1 Changes at a Glance**:

- Pace indicator dot on usage bars (visual parity with the menu bar rings)
- Animated bar fill on popover open, synchronized so both bars finish at the same moment
- Usage bars at white 50% opacity — better OS consistency than semantic grays
- Collapsible settings behind a gear icon (progressive disclosure)
- Inline About page explaining every UI element — a legend, not just credits
- Data loads on app launch, not on first click
- Keyboard shortcuts: Cmd+R (refresh), Cmd+Q (quit)
- VoiceOver accessibility labels on all interactive elements
- Sync timestamp updates in real-time while the popover is open
- Clearer error messages for network and authentication failures

**Artifacts to Capture**:
- Screenshot: the live GitHub Release page at v1.1 — the release itself as a portfolio artifact
- Screenshot: Sparkle update dialog as seen by a v1.0 user — proof the update channel works end-to-end
- Code snippet: `distribute.sh` — eight-stage pipeline in one script; demonstrates operational maturity alongside design and code skill
- Screenshot: popover in final shipped state — animated bars, pace dot, gear-collapsed settings — the visual baseline for any future iteration

**Story Thread**: This entry closes "The Build" arc and opens "The Reflection." The app is no longer a project — it is software. The release pipeline exists. The update channel is live. What follows will be driven by real feedback rather than assumed requirements. That shift — from building toward a spec to building in response to evidence — is where product thinking actually starts.

---

## 2026-03-12 — v2.5.0: Widget Layout System and the Design of Iterative Constraint

**Phase**: The Craft — designing a responsive layout system through active constraint and iteration

**What I Did**: Designed and shipped a complete widget layout system for medium and large WidgetKit widgets. This required solving three interlocking problems: how to display a variable number of providers without crowding the widget, what to do with empty space when provider count is low, and how to give users a reason to share the app without being intrusive. All layout decisions were validated in HTML mocks before a line of Swift was written. Shipped as v2.5.0 (build 27).

**Why It Matters**: WidgetKit is a constrained surface — no scrolling, fixed dimensions, tap interactions limited to URL schemes. Every layout tier, spacing value, and overflow strategy has to work at the extremes, not just the average case. This session was about building a system that handles 1 provider gracefully and 8+ providers gracefully with the same visual language. That kind of range doesn't emerge from a single design pass; it comes from working through every state explicitly.

**Key Decisions**:

1. **Timer preservation over layout convenience.** The first proposed solution to the medium widget overflow problem was replacing the countdown timer with a "+X in app" overflow indicator when providers exceeded the visible cap. I pushed back: the timer is one of the most useful pieces of information in the widget, and hiding it punishes users who have more providers configured. We iterated through three options before landing on a centered footer below the provider list — the timer stays top-right, the overflow indicator lives below the content it describes, and no user loses information they were already relying on. This is the difference between solving a layout problem and solving a user problem.

2. **Three layout tiers for the large widget, driven by testing not assumption.** My initial compact threshold for the large widget was 4+ providers. Testing showed 4 providers still fit comfortably in the spacious single-column layout. The threshold moved to 5+. The final tier structure — spacious (1–4), compact 2-column (5–7), compact 2-column with overflow footer (8+) — came from testing each provider count explicitly, not from extrapolating from a middle case. The 7-provider state was tested with and without the overflow footer before the tier boundary was finalized.

3. **48px label width over 52px — the 8px grid as a constraint, not a style preference.** When the "Requests" label was clipping in the spacious row, I proposed 52px as a fix. The correction: 4px of additional space is all that's needed, and 48px keeps the value on the 8px grid. This is a small moment, but it illustrates something important — the grid isn't decoration, it's a discipline that prevents accumulated visual drift across a component library.

4. **The Share CTA as empty-space strategy.** Low provider counts leave dead space at the bottom of the widget — 1–2 providers on medium, 5–6 on large. Rather than leaving it blank or filling it with generic tips, I wanted something functional. The Share CTA (SF Symbol `square.and.arrow.up` + "Tokenomics" text, 40% opacity) gives the empty space a job: gentle organic growth. It's subtle enough not to feel like an ad, functional enough to justify its presence. Implemented via a `tokenomics://share` deep link that opens `NSSharingServicePicker` — the only way to trigger code from a widget tap is a URL scheme, so the share action had to be routed through the app.

5. **HTML mocking as the primary design environment.** Every layout state was designed in HTML before touching Swift. A single mock file with 9 numbered states — one for every relevant provider count across medium and large — let me evaluate spacing, overflow behavior, and visual hierarchy quickly and without compile cycles. Slider controls in the HTML let me dial in gap values and padding in real time. Only when each state was validated did implementation begin. This workflow compresses the feedback loop dramatically: layout decisions that would take 10–15 minutes per iteration in Xcode take 30 seconds in a browser.

**What I Learned**: WidgetKit's tap model — `widgetURL` for the whole widget, `Link(destination:)` for a specific zone — creates a clean priority system. The Share CTA wraps its content in a `Link`, which takes precedence over the `widgetURL` tap target in its zone only. That meant I could add a tappable sub-region without restructuring the entire tap architecture. Non-obvious until you test it; worth knowing.

The header bottom padding (20px) being larger than the inter-provider gap (16–24px depending on tier) is a visual grouping technique: the providers cluster together and away from the header, which reads as a unit. Getting this right required explicit discussion — "the providers should group visually" — which is easier to articulate than to specify numerically. The HTML mock made it possible to feel the right value rather than calculate it.

**Artifacts to Capture**:
- HTML mock file (`widget-mockup.html` or `/mocks/` folder) — 9 states, all provider counts for medium and large; this is a rare artifact showing the design process, not just the outcome
- Screenshot: medium widget at 1, 2, 3, and 4+ providers — demonstrates the layout tier transitions in the final product
- Screenshot: large widget at 4, 5, 7, and 8+ providers — shows the three-tier system and overflow footer
- Screenshot: Share CTA in context (bottom of widget at low provider count) — the 40% opacity treatment and SF Symbol usage
- Diagram: widget tap architecture — `widgetURL` vs. `Link(destination:)` priority model, `tokenomics://share` and `tokenomics://open` deep links
- Before/after: medium widget at 4 providers before cap (crowded) vs. after (3 visible + footer)

**Story Thread**: This entry belongs firmly in "The Craft" arc — the phase where the interesting work is not what you build but what you refuse to accept. Every significant decision here came from pushing back on a first-pass solution: the timer survived because I wouldn't trade user information for layout tidiness; the 8px grid held because visual systems only work if you maintain them under pressure; the share CTA exists because empty space is a product decision, not a layout failure. The HTML mocking workflow is also worth foregrounding in any portfolio presentation — it shows that design velocity doesn't come from moving fast, it comes from testing in the right medium at the right time.

---

## 2026-03-17 — Connections Page Redesign: When the Model Breaks Before the UI Does

**Phase**: The Approach — product strategy and information architecture for an expanding provider landscape

**What Changed**: Tokenomics has shipped five coding providers and is ready to expand into creative AI tools (image generation, video, music/audio/voice). That expansion exposed a structural problem in the existing Connections page: a flat provider list assumes one connection equals one tool. It doesn't anymore. OpenAI's billing pool covers Codex CLI, DALL-E, and Sora under a single API key. Google AI's pool covers Gemini CLI, Nano Banana 2, and Veo. A flat list with individual toggles for each service would present a false affordance — toggling DALL-E off without touching Codex when they share the same credentials is not an action the user can actually take. Designed the Connections page redesign from scratch to solve this before building the first creative provider, not after.

**Why It Matters**: The mistake most products make with expanding scope is retrofitting the UI to fit new content rather than redesigning the model to fit new reality. Adding creative AI providers to the existing flat list would have shipped a UI where the controls don't match the underlying system — confusing at best, misleading at worst. Getting the information architecture right now gates everything else: ecosystem renames (Codex CLI → OpenAI, Gemini CLI → Google AI), creative provider integrations, and eventually the widget and popover surfaces that must stay coherent as the provider count grows.

**Key Decisions**:

1. **Shared billing pool = one toggle, not per-service sub-toggles.** The most tempting design was an accordion: an OpenAI row that expands to reveal Codex, DALL-E, and Sora as sub-items, each with its own toggle. This is a false affordance. You cannot connect to DALL-E without also connecting to Codex — they are the same OAuth credential. A sub-toggle implies independent control that doesn't exist. The correct model is one ecosystem entry with a subtitle listing included services ("Codex CLI · DALL-E · Sora"). One connection, one toggle, transparent about what it covers. Designing for what the system actually does rather than for the visual appearance of control is the principle here.

2. **Section-based organization to teach the AI landscape, not just list tools.** Grouping providers into Platforms, Coding Tools, Image Generation, Video Generation, and Music / Audio / Voice does more than organize the screen — it teaches users that the AI tool landscape has structure. A developer who has only used Claude Code and Copilot may not know that the same API key powering their text generation also covers image and video credits. The section model surfaces that structure implicitly. The Platforms section specifically signals "these are ecosystems, not individual tools," which sets the right expectations before a user connects for the first time.

3. **Three-state provider model: Connect → Visible → Hidden+Disconnect.** The original settings model was binary: connected or not connected. That's insufficient for the multi-provider case. A user might want to connect to Google AI to track usage but hide the provider from the popover and widgets while their usage is low. The three-state model handles this cleanly: "Not Connected" shows a Connect button; "Connected + Visible" shows a toggle ON; "Connected + Hidden" shows a toggle OFF with a Disconnect option that appears only in the off state. Progressive disclosure — the destructive action (Disconnect) only appears when the provider is already hidden — reduces the risk of accidental disconnection while still making it reachable.

4. **Settings sections are fixed; popover stays flat.** The organizational structure lives in Settings only. The popover's tab row stays as a flat, ordered list with free drag reorder — no sections, no category headers. This distinction matters because Settings and the popover serve different user intents. Settings is discovery and management: users need to understand what's available and how it's organized. The popover is workflow: users need fast access to the providers they've already configured. Imposing category sections on the popover would add cognitive overhead to the task where friction matters most. Same information, different surfaces, different structures — each optimized for the job it's doing.

5. **Ecosystem renames are label-only; icons already match.** The provider icons for Codex and Gemini already use the OpenAI logo and Google AI logo respectively — a decision made when the icons were designed. Renaming Codex CLI to OpenAI and Gemini CLI to Google AI is therefore a label change only. No icon assets need updating, no visual language shifts. The icons were right before the names caught up. This is the kind of small consistency that only becomes visible when you look at the whole system together rather than provider by provider.

**UX Thinking**: The core tension in this redesign was between organizational clarity and user control. Section labels help users understand the landscape; but sections in the popover would slow down the interaction that users repeat dozens of times a day. The insight was that these two jobs — "understand what's available" and "access what I use" — belong on different surfaces. Settings is the map; the popover is the route. Solving both on the same screen would have meant compromising both. Separating them let each surface be unambiguously optimized.

**The Number**: Five creative AI provider entries scoped, designed, and documented before any code was written — with three mapped to existing billing pools (no new auth infrastructure) and three flagged as placeholder pending public APIs. That scoping work prevents at least one rebuild cycle when the first creative provider ships.

**What I Learned**: Identifying that the flat list model was wrong before shipping the first creative provider required looking one step ahead of the current feature. Most of the design work was in understanding the billing pool structure across providers — the insight that OpenAI and Google each have shared pools is not obvious from looking at the tools individually. Mapping the ecosystem first, then designing the UI to reflect that map, is the correct sequence. Building the UI first and discovering the billing pool problem during integration would have meant a settings page redesign mid-feature-development, which is the most expensive time to do it.

The "Midjourney has no API" discovery also mattered for product confidence. Rather than treating this as a blocker, scoping it as a placeholder — with explicit conditions for when it becomes buildable — keeps the roadmap honest without removing the provider from the product vision. Placeholders are not admissions of failure; they are documented decisions about what you're waiting for.

**Artifacts to Capture**:
- `mocks/connections-mockup.html` — the primary design artifact for this session; shows all three provider states, section organization, and the ecosystem/shared-pool treatment
- Annotated screenshot of the Platforms section — specifically the "Codex CLI · DALL-E · Sora" subtitle pattern; this is the key visual proof of the "one toggle per ecosystem" decision
- Three-state diagram: Not Connected → Connected+Visible → Connected+Hidden+Disconnect; shows the progressive disclosure logic
- Updated roadmap section ("Connections Page Redesign") — documents all four design decisions with rationale; a decision record, not just a feature description
- Provider landscape map: coding tools vs. creative providers, with billing pool groupings marked — the strategic artifact that motivated the redesign

**Story Thread**: This entry belongs to "The Approach" arc — the phase where the right question is "what model does the UI need to reflect?" rather than "what should the UI look like?" The Connections page redesign is not a visual problem; it is a conceptual architecture problem. The flat list was always a simplification. Five providers across two billing ecosystems and five categories of creative AI tools made the simplification visible. Designing the correct model before writing the first line of integration code is the kind of decision that only looks obvious in hindsight.

---

## 2026-10-27 — The Pace Dot Shouldn't Wiggle: Decorative Motion vs. Data Motion

**Phase**: The Craft — a motion pass on the macOS 14 upgrade branch

**What Changed**: I asked for a motion pass because the animations are a big part of what makes the app feel good to use. The first move was to carry the website's brand motion spec into the native app: bars fill over 500ms on a gentle ease-out curve, and the pace dot drifts ±4px on a 2.5s loop. The drift went in first, and then we caught a problem. The spec was written for the marketing site, where the dot is decoration. In the app, the dot is the data. I replaced the wiggle with a one-time entrance: the bar grows in, the dot slides to its true position on a slightly longer timing, and then both hold still.

**Why It Matters**: The pace dot is the most important reading on a usage bar. Fill past the dot means you'll run out before the window resets. A dot that moves lies about its own value. When usage is clearly ahead of pace, the wiggle is harmless. When usage is right at pace (say 55% used, dot at 54.5%), the dot slides back and forth across the fill's edge, and the bar flips between "ahead" and "behind" every second. On a popover-width bar, 4px is about 1.2% of the window, which is the same size as the difference the user is trying to read. A data marker shouldn't move unless the data moves.

**Key Decision**: I rejected the wiggle, but I didn't just cut it. I asked what it was for. My read: "I think the intention is to grab the user's eye so they can find the dot faster." That intent is worth keeping. The motion just needed to carry meaning instead of noise. So the dot should travel to its real value, once, and stop. We prototyped three timings in an HTML motion study, all on the brand's Bars curve:

- **A. Together.** Fill and dot leave the left edge at the same time. One quick sweep, but the dot rides inside the fill and is easy to miss.
- **B. Fill, then dot.** The fill lands first, then the dot slides in half a second later. A strong two-beat reveal ("here's what you've used", then "here's where you should be"). But it takes a full second on every popover open, and it risks feeling slow with daily use.
- **C. Together, dot slower.** Both start at once. The fill takes 500ms and the dot takes 800ms, so the dot trails and lands last. This was my idea, and the one I chose. It's playful, and it still draws the eye to the pace dot because it's the last thing to settle.

C wins because it gets B's separate beat for the dot at 0.8s instead of 1s, in one continuous motion. It also stays on the brand curve, so it stays in-system.

**The Number**: 800ms for the dot, 500ms for the fill. That is 200ms faster than the two-beat version, and the dot still gets its own moment. Drift removed entirely: 0 continuous animations on data markers.

**UX Thinking**: Motion in a menu bar popover is repeated dozens of times a day, so it has to earn its time. The question for each animation was "what is this telling the user?" A fill that grows says "this is how much you've used." A dot that travels to its position says "look here." A dot that oscillates forever says nothing, and it blurs the one thing the user came to read. Ending at rest also means the eye can settle on a stable reading.

**UI Craft**: The dot's slide is a new token, `Tokens.Motion.paceSlide` (800ms, the brand Bars curve), animated separately from the fill's 500ms `barFill`. The percentage digits roll up with the fill so the number and the bar tell the same story. The drift modifier and its tokens were deleted rather than left unused. The decision went back into the brand motion table as a new "App · pace dot" row, next to the website spec. The design system now records that the app diverges from the site, and why.

**Accessibility**: With Reduce Motion on, bars and the dot appear at their final positions with no animation. The reading is identical; only the choreography is removed. I treated this as an equal state, not an afterthought, and the study page shows C side by side with the Reduce Motion version.

**Also in this pass**: The onboarding "connected" check gets a keyframe pop (0.6, 1.15, 0.95, 1). A brand-palette confetti burst is prototyped in HTML but not built in the app yet. While matching the confetti demo to the real screen, we found the pop had been attached to an icon the app never displays, and moved it to the large 64pt connected check.

**What I Learned**: A spec is only as portable as its purpose. The website's drift was right for a surface where the dot is decoration, and wrong for one where it's a reading. Naming the intent behind the spec ("help the eye find the dot") gave me a better answer than either keeping or cutting it. And a prototype has to be checked against the real screen: building the confetti demo to match the real layout is what showed that the app's pop code was on an icon the app never displays.

**Status (honest)**: The code is on `feat/macos14-upgrades`, uncommitted. It builds and tests pass. I haven't seen it in the running app yet, so the timing is chosen from the HTML study and not yet confirmed in the real popover.

**Artifacts to Capture**:
- The interactive motion study page (A/B/C plus Reduce Motion), private link: https://claude.ai/artifact/FkrrEsRijjUpVXKV1S15AU
- The before/after demo showing the dot flipping a near-pace bar between "ahead" and "behind"
- The brand motion table with the new "App · pace dot" row, next to the website values
- Screen recording of the popover opening in the real app, once I've seen it (with and without Reduce Motion)

**Story Thread**: This belongs in "The Craft" arc. The point is judgment: motion that earns its place, a spec questioned instead of copied, and a design system updated with the decision instead of left to drift. The designer-led moment is the reframe from "cut the wiggle" to "keep the intent, change the motion."

---

## 2026-11-30 — The Intro Film: Three Sounds That Tell the Whole Story

**Phase**: The Brand — a launch film for the website, the portfolio and LinkedIn

**What Changed**: I made a roughly 40-second intro film for Tokenomics in the spirit of Apple's short product films: the brand's cream, navy, blue and orange, the real provider icons, and the real logo. It tells the product's whole story with no voiceover. You use a lot of AI, and there are a lot of limits to track. Then you hit a wall, mid-thought. Tokenomics keeps every limit in one place. It tracks your usage in real time, while the pace dot shows if you're on track, with alerts when it's time to build again. It ends on the logo. The film went through 15 versions over one session, each one reviewed frame by frame and by ear.

**Why It Matters**: The film explains the product in the time it takes to scroll past it, and it doesn't depend on any one version of the app, so it can live on the site and in posts for a long time. It is also a brand artifact: motion, sound and copy designed as one system, not stock music laid over a screen recording.

**Key Decision — only three sounds**: The first sound pass had too many effects, and the story got lost in them. I cut it down to three: a **pop**, a **click** and a **whoosh**. Then I gave them a grammar: **pops initiate, clicks conclude**, and a whoosh means something travels far. Every sound had to land exactly on its visual and mean something. The opening dot pops in and the circle clicks closed. Each meter pops as it starts filling and clicks as it stops. The pace dot pops in, glides, and clicks into place. Claude's meter races up on accelerating clicks and ends on one heavy, low click: out of usage. The logo draws in as click, click, click, then the orange dot pops in, evenly spaced, the same pop that opened the film. With only three sounds, every one carries meaning, and a viewer learns the language without noticing.

**Craft details that came out of the reviews**:
- **A pop has to look like a pop.** Early versions eased elements in slowly while a 40ms pop sound played. Every pop animation became about 200ms with a tiny snap past full size, so picture and sound match.
- **Sound sets the pace, and the picture follows.** When the meters looked finished before their clicks ended, the fix wasn't the audio. The easing finished 95% of the motion in the first half, so the fills got a gentler curve that keeps moving until the last click.
- **Copy and motion are one beat.** "mid-thought." pops in on the exact heavy click where Claude's ring turns orange, the "oh no" moment. The how-it-works captions became one sentence across three scenes, ending on the reset celebration.
- **Reading time is a design constraint.** Two moments felt rushed, so the animations under them were slowed, not the text, until each line had about 2.5 seconds on screen.
- **Separate moves stay separate.** The icons fly up first, then the menu bar locks in behind them on one click. Before, the two motions blurred into what sounded like a ratchet.

**Story beat (found, then kept)**: As the 14 AI tools burst out of the orange dot, the dot shrinks. It began as a compositional choice to hand focus to the ring. In review it became the story: the dot is you, made small by everything you're juggling. The same orange dot pops back as the center of the Tokenomics logo at the end, putting you back in the middle.

**Technical approach**: The film is a web page animated with the Web Animations API, captured frame by frame through Chrome DevTools and encoded with ffmpeg. The soundtrack is synthesized from the page's own cue list (numpy: a hollow-cavity pop, a wood-block click, filtered-noise whooshes), so picture and sound share one clock and nothing needs a music license. A square 1080×1080 cut for LinkedIn renders from the same source.

**What I Learned**: Constraint made the sound design better. Limiting it to three sounds forced every sound to mean something, and the "pops initiate, clicks conclude" rule settled dozens of small timing questions on its own. Directing the film was mostly an exercise in noticing where picture, sound and words disagreed by a fraction of a second, and deciding which one should move.

**Artifacts to Capture**:
- `docs/brand/assets/marketing video/tokenomics-intro.mp4` (16:9) and the square LinkedIn cut
- The source folder (`docs/brand/assets/marketing video/source/`), with the sound rules in its README
- Before/after clips: the early many-sounds version vs. the three-sound version; the slow-eased pop vs. the 200ms pop

**Story Thread**: "The Brand" arc. It shows art direction, sound design and copy working as one system, and a designer setting the rules ("pops initiate, clicks conclude") that let an AI collaborator execute dozens of precise timing decisions.

---
