import type { ProviderUsageSnapshot } from './snapshot';
import { clearCachedOrg, getCachedOrg, setCachedOrg } from './storage';
import type { CachedClaudeOrg } from './storage';
import { mapToSnapshot, pickChatOrg, pickNonApiOrg, planFromOrg } from './claude-map';
import type { UsageResponse } from './claude-map';
import { directFetch, type SiteFetch } from './site-fetch';

const API_BASE = 'https://claude.ai/api';

export class AuthError extends Error {
  constructor() {
    super('Not signed in to claude.ai');
    this.name = 'AuthError';
  }
}

export class RateLimitError extends Error {
  constructor() {
    super('claude.ai rate limited the request');
    this.name = 'RateLimitError';
  }
}

// ── Public API ──────────────────────────────────────────────

export async function fetchClaudeUsage(siteFetch: SiteFetch = directFetch): Promise<ProviderUsageSnapshot> {
  const org = await getOrg(siteFetch);
  let usage: UsageResponse;
  try {
    usage = await fetchUsage(siteFetch, org.id);
  } catch (err) {
    // A cached org that now 403s may have been the wrong one; re-pick next poll.
    if (err instanceof AuthError) await clearCachedOrg();
    throw err;
  }
  return mapToSnapshot(usage, org.plan);
}

// The usage path takes the org id; Safari's in-tab allowlist (site-requests.ts)
// only lets a UUID through.
const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function getOrg(siteFetch: SiteFetch): Promise<CachedClaudeOrg> {
  const cached = await getCachedOrg();
  if (cached && ORG_ID.test(cached.id)) return cached;
  // Not a UUID: it would be refused on every poll, so fetch the org again.
  if (cached) await clearCachedOrg();

  const res = await siteFetch(`${API_BASE}/organizations`, { credentials: 'include' });
  throwOnAuthOrRateLimit(res);
  if (!res.ok) throw new Error(`organizations fetch failed: ${res.status}`);

  const orgs: unknown = await res.json();
  const chatOrg = pickChatOrg(orgs) ?? pickNonApiOrg(orgs);
  // No chat-capable org means there is no claude.ai plan to read (API-only login).
  if (!chatOrg?.uuid) throw new AuthError();

  const org = { id: chatOrg.uuid, plan: planFromOrg(chatOrg) };
  await setCachedOrg(org);
  return org;
}

async function fetchUsage(siteFetch: SiteFetch, orgId: string): Promise<UsageResponse> {
  const res = await siteFetch(`${API_BASE}/organizations/${orgId}/usage`, {
    credentials: 'include',
  });
  throwOnAuthOrRateLimit(res);
  if (!res.ok) throw new Error(`usage fetch failed: ${res.status}`);
  return (await res.json()) as UsageResponse;
}

function throwOnAuthOrRateLimit(res: Response): void {
  if (res.status === 401 || res.status === 403) throw new AuthError();
  if (res.status === 429) throw new RateLimitError();
}

