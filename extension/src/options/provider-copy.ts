/** Per-provider wording for the settings page. */

import type { ProviderId } from '../types';

/** What each row tracks. Same-brand pairs (Codex CLI/ChatGPT, Gemini CLI/Gemini app) are separate limits. */
export const PROVIDER_ABOUT: Record<ProviderId, string> = {
  claude: 'Chats and Claude Code share these limits',
  codex: 'OpenAI’s coding agent, in Terminal',
  chatgpt: 'Chats on chatgpt.com, separate from Codex CLI',
  gemini: 'Google’s coding agent, in Terminal',
  geminiConsumer: 'Chats on gemini.google.com, separate from Gemini CLI',
  copilot: 'Coding assistant in your editor',
  cursor: 'AI code editor',
  midjourney: 'Image generation (Fast hours)',
  elevenlabs: 'Voice generation credits',
  grok: 'Chats on grok.com (daily queries)',
  grokBot: 'Grok Bot agents, read by the Mac app with your Cursor sign-in',
  perplexity: 'Pro searches and research',
  leonardo: 'Image generation credits',
  suno: 'Music generation credits',
  udio: 'Music generation credits',
};

/** Providers that take an optional API key, with where to make one. */
export const API_KEY_HINTS = {
  elevenlabs:
    'Create one at elevenlabs.io under Developers → API Keys. If you restrict the key, set “User” to “Access”.',
  leonardo: 'Create one at app.leonardo.ai under API Access (a Leonardo API plan may be required).',
} as const;

export type ApiKeyProviderId = keyof typeof API_KEY_HINTS;

export function isApiKeyProvider(id: ProviderId): id is ApiKeyProviderId {
  return id in API_KEY_HINTS;
}
