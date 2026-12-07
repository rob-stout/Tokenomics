/**
 * The self-test's "am I signed in" calls: each reader's own session or account
 * endpoint, GET only, with the site's cookies. Only the HTTP status, whether
 * the answer was readable, and a yes/no come out; the body is never kept.
 * Pure, so the yes/no rules are unit-tested.
 */

import type { ProviderId } from '../types';

export interface SignInProbe {
  provider: ProviderId;
  url: string;
  headers?: Record<string, string>;
  /** Null: this endpoint can't say (no cookie session for this provider). */
  signedIn: ((status: number, body: unknown) => boolean) | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export const SIGN_IN_PROBES: readonly SignInProbe[] = [
  {
    provider: 'claude',
    url: 'https://claude.ai/api/organizations',
    signedIn: (status, body) => status === 200 && Array.isArray(body) && body.length > 0,
  },
  {
    provider: 'chatgpt',
    url: 'https://chatgpt.com/api/auth/session',
    signedIn: (status, body) => status === 200 && isObject(body) && typeof body['accessToken'] === 'string',
  },
  {
    provider: 'midjourney',
    url: 'https://www.midjourney.com/api/user-account',
    headers: { 'X-CSRF-Protection': '1' },
    signedIn: (status, body) => status === 200 && isObject(body),
  },
  {
    provider: 'grok',
    url: 'https://grok.com/rest/subscriptions',
    signedIn: (status) => status === 200,
  },
  {
    provider: 'perplexity',
    url: 'https://www.perplexity.ai/api/auth/session',
    signedIn: (status, body) => status === 200 && isObject(body) && isObject(body['user']),
  },
  {
    provider: 'udio',
    url: 'https://www.udio.com/api/users/current/api-usage',
    headers: { accept: 'application/json' },
    signedIn: (status) => status === 200,
  },
  {
    provider: 'leonardo',
    url: 'https://app.leonardo.ai/api/auth/get-session',
    signedIn: (status, body) =>
      status === 200 && isObject(body) && isObject(body['session']) && typeof body['session']['accessToken'] === 'string',
  },
  // ElevenLabs reads with a token from the page or an API key, not cookies:
  // this only shows whether the API host answers (and lets us read it).
  {
    provider: 'elevenlabs',
    url: 'https://api.us.elevenlabs.io/v1/user/subscription',
    signedIn: null,
  },
];

/** One line of detail; never includes the body. */
export function describeSignIn(status: number, signedIn: boolean | null): string {
  const answer = signedIn === null ? 'n/a (not a cookie session)' : signedIn ? 'yes' : 'no';
  return `HTTP ${status}, readable, signed in: ${answer}`;
}
