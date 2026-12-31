/**
 * Perplexity usage reader.
 *
 * Polls GET https://www.perplexity.ai/rest/rate-limit/all from the service
 * worker with `credentials: 'include'` (cookie auth).
 *
 * The plan comes from /rest/user/settings (subscription_tier pro|max); sign-in
 * from /api/auth/session. Free accounts get a daily window (3 Pro Searches/day);
 * Pro/Max get remaining counts only, because Perplexity publishes no reset time.
 *
 * ── WHY THERE IS NO PLAN→CAP TABLE (unlike Leonardo) ─────────────────────────
 * This endpoint returns REMAINING counts only — no totals — AND no
 * `plan`/`tier` field. So we cannot map a known plan to a fixed cap the way the
 * Leonardo reader does. Instead the cap is INFERRED as a high-water-mark: the
 * largest `remaining_*` value ever observed for each quota is treated as that
 * quota's cap (when the window is full, remaining == cap). Utilization is then
 * (cap - remaining) / cap.
 *
 * Caveat: until a full window has been observed at least once, the cap may be
 * under-calibrated (if the extension first sees the account mid-window). The
 * ring then under-reports usage until the next window reset bumps remaining back
 * to its true ceiling, at which point it self-corrects. It never over-reports.
 * The high-water-mark is persisted by the service worker (see storage.ts) and
 * passed into `mapToSnapshot`; `mergeCaps` computes the updated caps each poll.
 *
 * Real response (free account, 2026-06-01):
 *   {
 *     "free_queries": { "available": true, "remaining_detail": { "kind": "not_provided" } },
 *     "remaining_agentic_research": 0,
 *     "remaining_labs": 0,
 *     "remaining_pro": 5,
 *     "remaining_research": 0,
 *     "model_specific_limits": {},
 *     "sources": { ... ignored ... }
 *   }
 */

import { isFresh, type CachedValue, type ProviderUsageSnapshot, type WindowUsage } from './snapshot';

import { directFetch, type SiteFetch } from './site-fetch';

const RATE_LIMIT_URL = 'https://www.perplexity.ai/rest/rate-limit/all';
const SESSION_URL = 'https://www.perplexity.ai/api/auth/session';
const SETTINGS_URL = 'https://www.perplexity.ai/rest/user/settings';
const QUOTA_URL = 'https://www.perplexity.ai/rest/billing/quota';
const CREDITS_URL = 'https://www.perplexity.ai/rest/billing/credits';
const DAY_SEC = 86400;
/** Free accounts get a handful of Pro searches; anything above this means a paid plan. */
const FREE_PRO_MAX = 10;

/**
 * 'free' = confirmed no paid subscription (Pro Searches are 3/day, so a daily
 * window is right). 'paid' = Pro or Max: Perplexity publishes no reset time for
 * these counts, so we show remaining numbers and describe the cadence in text.
 * 'unknown' = settings couldn't be read; treated like paid (claim no reset).
 */
export type PerplexityPlan =
  | { kind: 'free' }
  | { kind: 'paid'; label: string }
  | { kind: 'unknown' };

interface UserSettingsResponse {
  subscription_tier?: string;
  subscription_status?: string;
}

const INACTIVE_STATUSES = new Set(['none', 'canceled', 'cancelled', 'inactive', 'expired', 'unpaid']);

/** Pure (exported for tests): /rest/user/settings → plan. */
export function parsePlan(raw: UserSettingsResponse): PerplexityPlan {
  const tier = (raw.subscription_tier ?? 'none').toLowerCase();
  const status = (raw.subscription_status ?? '').toLowerCase();
  if (tier === 'pro' || tier === 'max') {
    if (INACTIVE_STATUSES.has(status)) return { kind: 'free' };
    return { kind: 'paid', label: tier === 'max' ? 'Max' : 'Pro' };
  }
  if (tier === 'none' || tier === '') return { kind: 'free' };
  // A tier we don't know (e.g. enterprise): paid-style display, no plan name.
  return { kind: 'paid', label: '' };
}

/**
 * Inferred per-quota caps (high-water-mark). Each field is the largest
 * `remaining_*` value ever observed for that quota — used as the denominator
 * for the utilization ring. Persisted across polls by the service worker.
 */
export interface PerplexityCaps {
  pro?: number;
  research?: number;
  labs?: number;
}

export class AuthError extends Error {
  constructor(status: number) {
    super(`Not signed in to perplexity.ai (status ${status})`);
    this.name = 'AuthError';
  }
}

export class RateLimitError extends Error {
  constructor() {
    super('perplexity.ai rate limited the request');
    this.name = 'RateLimitError';
  }
}

// ── Response shape (confirmed against live API 2026-06-01) ───

interface RateLimitAllResponse {
  remaining_pro?: number;
  remaining_research?: number;
  remaining_labs?: number;
  remaining_agentic_research?: number;
  // free_queries and model_specific_limits present but not used for display.
}

// ── Fetch layer ───────────────────────────────────────────────

/**
 * /rest/rate-limit/all answers 200 with all zeros when signed out, so the HTTP
 * status can't tell "signed out" from "out of quota". /api/auth/session returns
 * `{}` when signed out. If the check itself fails we carry on rather than
 * report a false sign-out.
 */
async function assertSignedIn(siteFetch: SiteFetch): Promise<void> {
  let data: unknown;
  try {
    const res = await siteFetch(SESSION_URL, { credentials: 'include' });
    if (!res.ok) return;
    data = await res.json();
  } catch {
    return;
  }
  const user = (data as { user?: unknown } | null)?.user;
  if (!user) throw new AuthError(401);
}

async function fetchPlan(siteFetch: SiteFetch = directFetch): Promise<PerplexityPlan | null> {
  // The session's user.subscription_tier names the plan ("pro" / "max"). Since
  // late 2026 /rest/user/settings' subscription_tier holds the billing interval
  // ("monthly"), so it's only a fallback.
  for (const url of [SESSION_URL, SETTINGS_URL]) {
    try {
      const res = await siteFetch(url, { credentials: 'include' });
      if (!res.ok) continue;
      const body = (await res.json()) as { user?: UserSettingsResponse } & UserSettingsResponse;
      const fields = url === SESSION_URL ? body?.user : body;
      if (!fields) continue;
      const plan = parsePlan(fields);
      // A tier name we don't recognise ("monthly") isn't an answer; try the next source.
      if (plan.kind === 'paid' && plan.label === '' && url === SESSION_URL) continue;
      return plan;
    } catch {
      /* try the next source */
    }
  }
  return null;
}

/**
 * Plan for this poll: the cached one while fresh (~6h), else a fresh lookup.
 * A failed lookup keeps the last known plan; only a never-known plan is
 * 'unknown'. Exported for tests.
 */
export async function resolvePlan(
  prior: CachedValue<PerplexityPlan> | null,
  now: number,
  lookup: () => Promise<PerplexityPlan | null> = fetchPlan,
): Promise<CachedValue<PerplexityPlan>> {
  if (isFresh(prior, now)) return prior;
  const found = await lookup();
  if (found) return { value: found, at: now };
  return prior ?? { value: { kind: 'unknown' }, at: now - 6 * 3600 * 1000 }; // unknown: retry next poll
}

/** All counts zero = either signed out or genuinely out of quota. */
export function looksSignedOut(raw: RateLimitAllResponse): boolean {
  return (
    num(raw.remaining_pro) === 0 &&
    num(raw.remaining_research) === 0 &&
    num(raw.remaining_labs) === 0 &&
    num(raw.remaining_agentic_research) === 0
  );
}

async function fetchRateLimitAll(siteFetch: SiteFetch): Promise<RateLimitAllResponse> {
  const res = await siteFetch(RATE_LIMIT_URL, { credentials: 'include' });

  if (res.status === 401 || res.status === 403) throw new AuthError(res.status);
  if (res.status === 429) throw new RateLimitError();
  if (!res.ok) throw new Error(`perplexity rate-limit fetch failed: ${res.status}`);

  return (await res.json()) as RateLimitAllResponse;
}

// ── Billing (Pro / Max) ───────────────────────────────────────

/**
 * Paid accounts have two meters the search counts don't show (live 2026-11-30,
 * Pro): a WEEKLY usage pool (`/rest/billing/quota` → percent_used, reset_date;
 * the week starts at the first task) and a credit balance that takes over when
 * the pool runs out (`/rest/billing/credits`). One long agent task took the
 * pool 0 → 100% in 11 minutes, then spent credits, while remaining_pro stayed
 * at 200. Free accounts get 403 / 404 here.
 */
export interface PerplexityBilling {
  weekly?: { percentUsed: number; resetsAt: string | null };
  credits?: { balanceCents: number; totalCents: number };
}

interface QuotaResponse { percent_used?: number; reset_date?: string | null }
interface CreditsResponse {
  balance_cents?: number;
  current_period_purchased_cents?: number;
  credit_grants?: ReadonlyArray<{ amount_cents?: number }>;
}

/** Pure (exported for tests). */
export function parseBilling(quota: QuotaResponse | null, credits: CreditsResponse | null): PerplexityBilling {
  const out: PerplexityBilling = {};
  if (quota && typeof quota.percent_used === 'number' && Number.isFinite(quota.percent_used)) {
    const reset = typeof quota.reset_date === 'string' && quota.reset_date ? quota.reset_date : null;
    out.weekly = { percentUsed: Math.min(100, Math.max(0, Math.round(quota.percent_used))), resetsAt: reset };
  }
  if (credits && typeof credits.balance_cents === 'number' && Number.isFinite(credits.balance_cents)) {
    const granted = (credits.credit_grants ?? []).reduce((sum, g) => sum + num(g?.amount_cents), 0);
    const total = Math.max(granted + num(credits.current_period_purchased_cents), credits.balance_cents);
    if (total > 0) out.credits = { balanceCents: Math.max(0, credits.balance_cents), totalCents: total };
  }
  return out;
}

async function getOptionalJson<T>(siteFetch: SiteFetch, url: string): Promise<T | null> {
  try {
    const res = await siteFetch(url, { credentials: 'include' });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

async function fetchBilling(siteFetch: SiteFetch): Promise<PerplexityBilling> {
  const [quota, credits] = await Promise.all([
    getOptionalJson<QuotaResponse>(siteFetch, QUOTA_URL),
    getOptionalJson<CreditsResponse>(siteFetch, CREDITS_URL),
  ]);
  return parseBilling(quota, credits);
}

// ── Public API ────────────────────────────────────────────────

/**
 * Fetch Perplexity search-quota usage using the web session cookie.
 *
 * @param priorCaps - The previously persisted high-water-mark caps. Returns the
 *                    updated caps alongside the snapshot so the service worker
 *                    can persist them for the next poll.
 */
export async function fetchPerplexityUsage(
  priorCaps: PerplexityCaps = {},
  priorPlan: CachedValue<PerplexityPlan> | null = null,
  siteFetch: SiteFetch = directFetch,
): Promise<{
  snapshot: ProviderUsageSnapshot;
  caps: PerplexityCaps;
  plan: CachedValue<PerplexityPlan>;
}> {
  const now = Date.now();
  const raw = await fetchRateLimitAll(siteFetch);
  // Only ask the session endpoint when the numbers could mean "signed out".
  if (looksSignedOut(raw)) await assertSignedIn(siteFetch);
  // A cached plan can't be right once the counts say otherwise: paid-sized counts
  // on a cached "free" (an upgrade), or free-sized counts on a cached paid plan (a
  // cancellation: live 2026-11-30, 200 -> 3). Look the plan up again instead of
  // waiting out the cache.
  const pro = num(raw.remaining_pro);
  const stale =
    (priorPlan?.value.kind === 'free' && pro > FREE_PRO_MAX) ||
    (priorPlan?.value.kind === 'paid' && pro <= FREE_PRO_MAX);
  const plan = await resolvePlan(stale ? null : priorPlan, now, () => fetchPlan(siteFetch));
  // Totals are learned per plan: after a plan change the old highs (200 Pro
  // searches) would make 3 left on Free read as 99% used.
  const planChanged = priorPlan !== null && priorPlan.value.kind !== plan.value.kind;
  const caps = mergeCaps(raw, planChanged ? {} : priorCaps);
  const billing = plan.value.kind === 'free' ? {} : await fetchBilling(siteFetch);
  const snapshot = mapToSnapshot(raw, caps, now, plan.value, billing);
  return { snapshot, caps, plan };
}

/**
 * Fold this response's remaining counts into the high-water-mark caps.
 * Pure; exported for unit testing. Only fields present in the response are
 * updated, so a temporarily-missing field never resets a known cap.
 */
export function mergeCaps(
  raw: RateLimitAllResponse,
  prior: PerplexityCaps = {},
): PerplexityCaps {
  const next: PerplexityCaps = { ...prior };
  if (typeof raw.remaining_pro === 'number') {
    next.pro = Math.max(prior.pro ?? 0, raw.remaining_pro);
  }
  if (typeof raw.remaining_research === 'number') {
    next.research = Math.max(prior.research ?? 0, raw.remaining_research);
  }
  if (typeof raw.remaining_labs === 'number') {
    next.labs = Math.max(prior.labs ?? 0, raw.remaining_labs);
  }
  return next;
}

/**
 * Pure mapper from a RateLimitAllResponse to a ProviderUsageSnapshot.
 * Exported for unit testing.
 *
 * @param raw  - The parsed JSON from /rest/rate-limit/all.
 * @param caps - High-water-mark caps used as the utilization denominator. When a
 *               cap is unknown (0 / absent), the ring stays at 0 and the sublabel
 *               falls back to a remaining-only "X left" form.
 * @param now  - Current time in milliseconds (injectable for tests).
 * @param plan - From /rest/user/settings. Free keeps the daily window; paid and
 *               unknown show remaining counts only (no reset, no inferred cap).
 */
export function mapToSnapshot(
  raw: RateLimitAllResponse,
  caps: PerplexityCaps = {},
  now: number = Date.now(),
  plan: PerplexityPlan = { kind: 'free' },
  billing: PerplexityBilling = {},
): ProviderUsageSnapshot {
  if (plan.kind !== 'free') return mapPaid(raw, caps, plan, now, billing);

  const remainingPro = num(raw.remaining_pro);
  const remainingResearch = num(raw.remaining_research);
  const remainingLabs = num(raw.remaining_labs);

  const shortWindow: WindowUsage = {
    label: 'Pro Searches',
    utilization: utilizationFor(remainingPro, caps.pro),
    resetsAt: new Date(now + DAY_SEC * 1000).toISOString(),
    windowDurationSec: DAY_SEC,
    sublabelOverride: remainingSublabel(remainingPro, caps.pro, 'Pro left'),
  };

  // Only include the Deep Research long window once we've seen a quota for it.
  // Free accounts report remaining_research: 0 with no quota at all, which
  // would otherwise show an empty bar reading "0 left".
  const longWindow: WindowUsage | null =
    typeof raw.remaining_research === 'number' && (remainingResearch > 0 || (caps.research ?? 0) > 0)
      ? {
          label: 'Deep Research',
          utilization: utilizationFor(remainingResearch, caps.research),
          resetsAt: new Date(now + DAY_SEC * 1000).toISOString(),
          windowDurationSec: DAY_SEC,
          sublabelOverride: remainingSublabel(remainingResearch, caps.research, 'left'),
        }
      : null;

  // Surface labs remaining in extras if present (non-zero or explicitly provided).
  const extras: ProviderUsageSnapshot['extras'] = {};
  if (typeof raw.remaining_labs === 'number' && remainingLabs > 0) {
    // Labs gets a synthetic window entry — no standard slot for it, so it will
    // only appear in providers that surface extras (e.g. a future Labs section).
    // For now it is captured but not displayed in the main UI.
    extras.labsRemaining = {
      label: 'Labs',
      utilization: utilizationFor(remainingLabs, caps.labs),
      resetsAt: new Date(now + DAY_SEC * 1000).toISOString(),
      windowDurationSec: DAY_SEC,
      sublabelOverride: remainingSublabel(remainingLabs, caps.labs, 'left'),
    };
  }

  return {
    provider: 'perplexity',
    shortWindow,
    longWindow,
    extras,
    planLabel: 'Free',
    capturedAt: now,
    estimated: false,
  };
}

function planName(plan: PerplexityPlan): string {
  return plan.kind === 'free' ? 'Free' : plan.kind === 'paid' ? plan.label : '';
}

// Cadence text for paid plans; Perplexity gives no timestamps, so it stays text.
const PRO_CADENCE = 'resets weekly';
const RESEARCH_CADENCE = 'recovers monthly';
const WEEK_MS = 7 * 86_400_000;
const MONTH_MS = 30 * 86_400_000;

/**
 * Pro / Max: Perplexity publishes no reset time, so the numbers are ESTIMATED.
 * Utilization uses the same high-water-mark cap as Free (highest remaining ever
 * seen ~ cap), so the Mac's alerts can work; the snapshot is marked estimated.
 * The reset is a far-future placeholder (a week / a month out) because the Mac
 * drops a reading whose reset has passed; the sublabel is static text with no
 * countdown and `windowDurationSec: 0` keeps the pace dot off.
 */
function mapPaid(
  raw: RateLimitAllResponse,
  caps: PerplexityCaps,
  plan: PerplexityPlan,
  now: number,
  billing: PerplexityBilling = {},
): ProviderUsageSnapshot {
  const countWindow = (
    label: string,
    remaining: number,
    cap: number | undefined,
    cadence: string,
    placeholderMs: number,
  ): WindowUsage => ({
    label,
    utilization: utilizationFor(remaining, cap),
    resetsAt: new Date(now + placeholderMs).toISOString(),
    windowDurationSec: 0,
    sublabelOverride: `${remaining} left · ${cadence}`,
  });

  const extras: ProviderUsageSnapshot['extras'] = {};
  if (typeof raw.remaining_labs === 'number' && raw.remaining_labs > 0) {
    extras.labsRemaining = countWindow('Labs', raw.remaining_labs, caps.labs, RESEARCH_CADENCE, MONTH_MS);
  }

  const proSearches = countWindow('Pro Searches', num(raw.remaining_pro), caps.pro, PRO_CADENCE, WEEK_MS);
  const deepResearch =
    typeof raw.remaining_research === 'number'
      ? countWindow('Deep Research', raw.remaining_research, caps.research, RESEARCH_CADENCE, MONTH_MS)
      : null;
  if (billing.credits) {
    extras.usageCredits = {
      used: (billing.credits.totalCents - billing.credits.balanceCents) / 100,
      limit: billing.credits.totalCents / 100,
      currency: 'USD',
    };
  }

  // The weekly pool is the limit people actually hit, and it's exact: make it
  // the main bar. The counts move down a slot.
  if (billing.weekly) {
    const w = billing.weekly;
    const weekly: WindowUsage = w.resetsAt
      ? { label: 'Weekly usage', utilization: w.percentUsed, resetsAt: w.resetsAt, windowDurationSec: WEEK_MS / 1000 }
      : {
          label: 'Weekly usage',
          utilization: w.percentUsed,
          resetsAt: new Date(now + WEEK_MS).toISOString(),
          windowDurationSec: 0,
          sublabelOverride: 'Week starts with your next task',
        };
    if (deepResearch) extras.scopedWeekly = [deepResearch];
    return {
      provider: 'perplexity',
      shortWindow: weekly,
      longWindow: proSearches,
      extras,
      planLabel: planName(plan) || 'Perplexity',
      capturedAt: now,
      estimated: false,
    };
  }

  return {
    provider: 'perplexity',
    shortWindow: proSearches,
    longWindow: deepResearch,
    extras,
    planLabel: planName(plan) || 'Perplexity',
    capturedAt: now,
    estimated: true,
  };
}

// ── Helpers ───────────────────────────────────────────────────

/**
 * Utilization% from a remaining count and an inferred cap. Unknown cap (0 or
 * undefined) → 0 (empty ring) rather than a fabricated percentage.
 */
function utilizationFor(remaining: number, cap: number | undefined): number {
  if (!cap || cap <= 0) return 0;
  const used = cap - remaining;
  return Math.min(100, Math.max(0, Math.round((used / cap) * 100)));
}

/**
 * Sublabel for a quota: "X of Y left" once the cap is known, else "X <noun>".
 */
function remainingSublabel(remaining: number, cap: number | undefined, noun: string): string {
  if (cap && cap > 0) return `${remaining} of ${cap} left`;
  return `${remaining} ${noun}`;
}

/** Safely coerce an unknown value to a finite number; returns 0 otherwise. */
function num(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const parsed = parseFloat(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}
