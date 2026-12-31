# Tokenomics Privacy Policy

**Effective date:** December 30, 2026
**Owned by:** Acorn Designs, LLC
**Created by:** Rob Stout
**Contact:** hello@trytokenomics.com

---

## What Tokenomics accesses

Tokenomics reads authentication credentials stored locally on your Mac by the AI tools you have installed:

- **Claude Code** — OAuth token from macOS Keychain (`Claude Code-credentials`)
- **GitHub Copilot** — OAuth token via the `gh` CLI
- **Cursor** — session token from Cursor's local config
- **OpenAI Codex CLI** — OAuth token from `~/.codex/auth.json`
- **Google Gemini CLI** — OAuth credentials from `~/.gemini/oauth_creds.json`
- **Stability AI, Runway** — API keys you paste into Tokenomics, stored in the macOS Keychain (plus an ElevenLabs API key, if you added one in an earlier version; current versions get ElevenLabs from the browser extension)

Tokenomics reads your AI tools' sign-ins into memory as needed. It never saves a copy, logs them, or sends them anywhere other than the provider endpoints below. API keys you paste in are kept in the macOS Keychain.

## Network calls Tokenomics makes

Tokenomics makes outbound API calls only to the provider endpoints that own your usage data:

| Provider | Endpoint(s) |
|---|---|
| Anthropic | `https://api.anthropic.com/api/oauth/usage` |
| GitHub | `https://api.github.com/copilot_internal/user` |
| Cursor | `https://api2.cursor.sh/aiserver.v1.DashboardService/` (your usage and plan), `https://cursor.com/api/usage-summary` |
| Stability AI | `https://api.stability.ai/v1/user/balance` |
| Runway | `https://api.dev.runwayml.com/v1/organization` |
| ElevenLabs | `https://api.elevenlabs.io/v1/user/subscription` |

OpenAI and Google usage data is read from local CLI session files; no network calls are made for those providers.

Midjourney, Suno, Udio and the other AI sites are read only by the optional browser extension, from your own signed-in sessions. The Mac app makes no network calls to those sites. It receives just the usage numbers, over a link that stays on your Mac. What the extension reads and stores is listed at <https://trytokenomics.com/privacy>.

Tokenomics also checks for app updates via [Sparkle](https://sparkle-project.org), which contacts:

| Purpose | URL |
|---|---|
| Update check | `https://raw.githubusercontent.com/rob-stout/Tokenomics/main/appcast.xml` |
| The update itself, when you install one | `https://github.com/rob-stout/Tokenomics/releases` |

If you use guided setup to install a coding tool, Tokenomics also downloads that tool from its official source.

## What Tokenomics does NOT do

- No analytics or telemetry of any kind
- No third-party analytics, advertising or tracking code. (The app uses the Sparkle update framework, which sends no data about you.)
- No data collection, aggregation, or transmission to any server controlled by the author
- No tracking of how you use the app
- No crash reporting

## What Tokenomics saves on your Mac

Tokenomics never saves your chats or a copy of your AI tools' sign-ins. It does save these on your Mac, and sends none of them to us:

- Your settings, and any API key you paste in (in the macOS Keychain)
- The latest usage numbers for each tool: percentages, reset times and plan names, for the app's next start, the desktop widgets and the browser extension
- For Stability AI and Runway, your credit balance for each of the last 30 days, to work out how fast you're using it
- A small log of the link to the browser extension: times, counts and errors, never your usage numbers or sign-ins. It starts over at about 1 MB
- Small link files that let the browser extension reach the Mac app
- If you use guided setup, the coding tools it installs for you

**Uninstall Tokenomics…** in Settings removes the settings, saved numbers, log, link files and the Keychain items Tokenomics created. It leaves your AI tools and their sign-ins in place.

## Changes to this policy

If this policy changes, the updated version will be published in this repository with a new effective date. Significant changes will be noted in the release notes.

## Contact

Questions about this policy: hello@trytokenomics.com
