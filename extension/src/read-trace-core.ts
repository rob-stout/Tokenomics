/**
 * Read traces: what each step of one provider read did, so a failed read
 * names the exact step that failed ("usage http-403", "tab no-tab").
 *
 * Privacy is enforced by the vocabulary, not by care at each call site:
 * every step name, result and detail comes from a closed list defined in
 * this file, and the sanitiser drops anything else at runtime (a cast or a
 * stored value can't smuggle in a URL, id, email, plan name, error message
 * or token). Numbers are the only open values: milliseconds, counts and
 * HTTP statuses, rounded and capped.
 *
 * Pure (no browser APIs), so it runs under node tests and in any bundle.
 */

import { PROVIDERS, type ProviderId } from './types';

// ── Vocabulary ─────────────────────────────────────────────────────────────

/** Whose read a trace describes: a provider, or the Mac bridge exchange. */
export type TraceSubject = ProviderId | 'mac-sync';

const SUBJECTS: readonly string[] = [...PROVIDERS, 'mac-sync'];

/** What started the read. */
export const TRACE_TRIGGERS = [
  'alarm',
  'refresh',
  'activity',
  'popup-open',
  'install',
  'stale-check',
  'self-test',
  /** The user agreed on the consent screen. */
  'consent-granted',
  /** The site's tab came into view or loaded (Safari). */
  'site-opened',
  /** The user granted a site's access (Safari). */
  'access-granted',
  /** The Mac app asked for a refresh over the bridge. */
  'mac-request',
  /** A content script handed over a fresh site token. */
  'token-captured',
  /** The user saved an API key. */
  'key-saved',
  /** A plan setting changed (ChatGPT). */
  'plan-change',
  /** A ChatGPT message was observed (local estimate). */
  'message',
  /** A page reader's own timer sent a reading (Gemini, Suno). */
  'page',
  /** A new reading was stored (bridge send). */
  'reading',
  /** Settings or order changed (bridge send). */
  'settings',
  /** The background started (bridge ping). */
  'startup',
] as const;
export type TraceTrigger = (typeof TRACE_TRIGGERS)[number];

/** Step names: the read's gates and phases, then the endpoint labels. */
export const TRACE_STEPS = [
  // Gates
  'consent',
  'backoff',
  // Safari: the site permission and the tab the request runs in
  'access',
  'tab',
  // Credentials
  'key',
  'credentials',
  // Endpoint labels (see read-trace-fetch.ts; never a URL)
  'organizations',
  'usage',
  'session',
  'account',
  'codex-usage',
  'chat-limits',
  'subscriptions',
  'subscription',
  'rate-limits',
  'credits',
  'settings',
  'quota',
  'balance',
  'request',
  // Outcome of the read
  'sign-in',
  'parse',
  'plan',
  'estimate',
  'store',
  'sync',
  // Page readers (Gemini, Suno): the hops of a "read now"
  'tabs',
  'ask',
  'reattach',
  'page-consent',
  'main-world',
  'read',
  'relay',
  // Mac bridge
  'snapshots',
  'host',
  'reply',
] as const;
export type TraceStepName = (typeof TRACE_STEPS)[number];

/** How a step ended: `ok`, or a failure kind. HTTP statuses are `http-<status>`. */
export const TRACE_RESULTS = [
  'ok',
  'skipped',
  'no-consent',
  'backoff',
  'no-access',
  'no-tab',
  'tab-not-ready',
  'inject-failed',
  'no-answer',
  'signed-out',
  'network-error',
  'timeout',
  'bad-shape',
  'no-credentials',
  'key-rejected',
  'key-store-error',
  'store-failed',
  'sync-failed',
  'error',
] as const;
export type TraceHttpResult = `http-${number}`;
export type TraceResult = (typeof TRACE_RESULTS)[number] | TraceHttpResult;

/** The only words a detail may be (endpoint labels are step names, not details). */
export const TRACE_DETAIL_LABELS = [
  'scheduled',
  'api-key',
  'site-token',
  'session',
  'captured',
  'exact',
  'estimate',
  'cleared',
  'partial',
  'incognito',
  'discarded',
  'no-id',
  'no-host',
  'native-error',
  'host-error',
] as const;
export type TraceDetailLabel = (typeof TRACE_DETAIL_LABELS)[number];
/** A count, HTTP status or duration, or a fixed label. */
export type TraceDetail = number | TraceDetailLabel;

export interface TraceStep {
  step: TraceStepName;
  result: TraceResult;
  detail?: TraceDetail;
  /** How long a request took. */
  ms?: number;
}

export interface ReadTrace {
  provider: TraceSubject;
  trigger: TraceTrigger;
  /** When the read ended, rounded down to the minute. */
  at: number;
  /** The whole read. */
  ms: number;
  /** Whether the read as a whole succeeded (a tolerated 403 on an optional endpoint can sit in an ok trace). */
  ok: boolean;
  steps: TraceStep[];
  /** Steps past MAX_TRACE_STEPS were dropped. */
  truncated?: true;
}

export const MAX_TRACE_STEPS = 20;
/** Upper bound for any number in a trace (a day in ms; far above any count or status). */
const MAX_NUMBER = 86_400_000;
const MINUTE_MS = 60_000;

// ── Sanitiser ──────────────────────────────────────────────────────────────

const STEP_SET: ReadonlySet<string> = new Set(TRACE_STEPS);
const RESULT_SET: ReadonlySet<string> = new Set(TRACE_RESULTS);
const LABEL_SET: ReadonlySet<string> = new Set(TRACE_DETAIL_LABELS);
const TRIGGER_SET: ReadonlySet<string> = new Set(TRACE_TRIGGERS);
const HTTP_RESULT = /^http-[1-5]\d\d$/;

export function isTraceResult(value: unknown): value is TraceResult {
  return typeof value === 'string' && (RESULT_SET.has(value) || HTTP_RESULT.test(value));
}

export function isTraceSubject(value: unknown): value is TraceSubject {
  return typeof value === 'string' && SUBJECTS.includes(value);
}

export function isTraceTrigger(value: unknown): value is TraceTrigger {
  return typeof value === 'string' && TRIGGER_SET.has(value);
}

/** A finite, non-negative whole number within bounds, or undefined. */
function safeNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.min(Math.round(value), MAX_NUMBER);
}

function safeDetail(value: unknown): TraceDetail | undefined {
  if (typeof value === 'number') return safeNumber(value);
  return typeof value === 'string' && LABEL_SET.has(value) ? (value as TraceDetailLabel) : undefined;
}

/**
 * One step rebuilt from known words only. A step whose name or result isn't
 * on the lists is dropped (null); a detail or duration that isn't allowed is
 * dropped from the step.
 */
export function sanitizeStep(raw: unknown): TraceStep | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.step !== 'string' || !STEP_SET.has(r.step) || !isTraceResult(r.result)) return null;
  const step: TraceStep = { step: r.step as TraceStepName, result: r.result };
  const detail = safeDetail(r.detail);
  if (detail !== undefined) step.detail = detail;
  const ms = safeNumber(r.ms);
  if (ms !== undefined) step.ms = ms;
  return step;
}

/** A whole trace rebuilt from known words only (stored data is checked the same way). */
export function sanitizeTrace(raw: unknown): ReadTrace | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!isTraceSubject(r.provider) || !isTraceTrigger(r.trigger)) return null;
  const at = safeMinute(r.at);
  if (at === undefined || typeof r.ok !== 'boolean' || !Array.isArray(r.steps)) return null;
  const steps = r.steps
    .slice(0, MAX_TRACE_STEPS)
    .map(sanitizeStep)
    .filter((s): s is TraceStep => s !== null);
  const trace: ReadTrace = { provider: r.provider, trigger: r.trigger, at, ms: safeNumber(r.ms) ?? 0, ok: r.ok, steps };
  if (r.truncated === true || r.steps.length > MAX_TRACE_STEPS) trace.truncated = true;
  return trace;
}

function safeMinute(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return roundToMinute(value);
}

export function roundToMinute(ms: number): number {
  return Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

/** A failure kind: anything but `ok` and `skipped`. */
export function isFailure(result: TraceResult): boolean {
  return result !== 'ok' && result !== 'skipped';
}

/** Index of the first failing step of a failed trace; null for an ok one. */
export function firstFailureIndex(trace: ReadTrace): number | null {
  if (trace.ok) return null;
  const i = trace.steps.findIndex((s) => isFailure(s.result));
  return i === -1 ? null : i;
}

// ── Recorder ───────────────────────────────────────────────────────────────

export interface TraceRecorder {
  readonly provider: TraceSubject;
  step(step: TraceStepName, result: TraceResult, detail?: TraceDetail, ms?: number): TraceRecorder;
  /** The last step recorded, if any. */
  last(): TraceStep | undefined;
  /** Whether any step failed so far. */
  hasFailure(): boolean;
  /** The first step that failed, if any. */
  firstFailure(): TraceStep | undefined;
  /** The steps so far (a copy). */
  steps(): TraceStep[];
  /** Says how the read ended when the steps alone don't (a tolerated failure, or a skip that's fine). */
  outcome(ok: boolean): void;
  /** Ends the trace once (later calls return null) and hands it to the sink. */
  end(): ReadTrace | null;
  /** Drops the trace: nothing is handed to the sink. */
  discard(): void;
}

export type TraceSink = (trace: ReadTrace) => void;

let sink: TraceSink | null = null;

/** Where finished traces go (the background's store; tests' collectors). */
export function setTraceSink(next: TraceSink | null): void {
  sink = next;
}

export interface StartOptions {
  now?: () => number;
  /** When the read started, if before this call. */
  startedAt?: number;
}

export function startTrace(provider: TraceSubject, trigger: TraceTrigger, options: StartOptions = {}): TraceRecorder {
  const now = options.now ?? Date.now;
  const startedAt = options.startedAt ?? now();
  const steps: TraceStep[] = [];
  let truncated = false;
  let explicitOk: boolean | null = null;
  let done = false;
  const recorder: TraceRecorder = {
    provider,
    step(step, result, detail, ms) {
      if (done) return recorder;
      if (steps.length >= MAX_TRACE_STEPS) {
        truncated = true;
        return recorder;
      }
      const clean = sanitizeStep({ step, result, detail, ms });
      if (clean) steps.push(clean);
      return recorder;
    },
    last: () => steps[steps.length - 1],
    hasFailure: () => steps.some((s) => isFailure(s.result)),
    firstFailure: () => steps.find((s) => isFailure(s.result)),
    steps: () => [...steps],
    outcome(ok) {
      explicitOk = ok;
    },
    end() {
      if (done) return null;
      done = true;
      const end = now();
      const trace: ReadTrace = {
        provider,
        trigger,
        at: roundToMinute(end),
        ms: safeNumber(end - startedAt) ?? 0,
        ok: explicitOk ?? !steps.some((s) => isFailure(s.result)),
        steps: [...steps],
      };
      if (truncated) trace.truncated = true;
      try {
        sink?.(trace);
      } catch {
        // A trace must never break the read it describes.
      }
      return trace;
    },
    discard() {
      done = true;
    },
  };
  return recorder;
}

// ── Log line (diagnostics builds) ──────────────────────────────────────────

function describeStep(s: TraceStep): string {
  const extras: string[] = [];
  if (s.detail !== undefined) extras.push(String(s.detail));
  if (s.ms !== undefined) extras.push(`${s.ms} ms`);
  return extras.length > 0 ? `${s.step} ${s.result} (${extras.join(', ')})` : `${s.step} ${s.result}`;
}

/**
 * `trace claude (alarm): 1 consent ok · 2 tab ok (2) · 3 usage http-403 (88 ms)
 * ← first failure · 4 parse skipped (412 ms)`.
 */
export function formatTraceLine(trace: ReadTrace): string {
  const failedAt = firstFailureIndex(trace);
  const steps = trace.steps.map((s, i) => `${i + 1} ${describeStep(s)}${i === failedAt ? ' ← first failure' : ''}`);
  if (trace.truncated) steps.push('…');
  const body = steps.length > 0 ? steps.join(' · ') : 'no steps';
  return `trace ${trace.provider} (${trace.trigger}): ${body} (${trace.ms} ms)`;
}

// ── Keeping the last traces (pure; persisted by read-trace.ts) ─────────────

/**
 * Per subject: the last trace, and the last failed one when the last trace
 * isn't it (so a success doesn't hide an intermittent failure).
 */
export interface StoredTraces {
  last: Partial<Record<TraceSubject, ReadTrace>>;
  failed: Partial<Record<TraceSubject, ReadTrace>>;
}

export const emptyTraces = (): StoredTraces => ({ last: {}, failed: {} });

/** A repeat of the same shape within this time isn't written again. */
export const TRACE_REFRESH_MS = 30 * MINUTE_MS;
/** The stored traces' JSON stays under this. */
export const MAX_TRACE_BYTES = 16_384;

/** What makes two traces the same for storage: trigger, outcome and each step's name and result (timings vary). */
export function traceShape(trace: ReadTrace): string {
  return [trace.trigger, trace.ok ? 'ok' : 'fail', ...trace.steps.map((s) => `${s.step}:${s.result}`)].join('|');
}

function sameRecent(previous: ReadTrace | undefined, next: ReadTrace, refreshMs: number): boolean {
  return previous !== undefined && traceShape(previous) === traceShape(next) && next.at - previous.at < refreshMs;
}

/**
 * `stored` with `trace` added, or null when nothing changed materially (the
 * same shape as the last one, written less than `refreshMs` ago).
 */
export function mergeTrace(stored: StoredTraces, trace: ReadTrace, refreshMs = TRACE_REFRESH_MS): StoredTraces | null {
  const p = trace.provider;
  const previous = stored.last[p];
  if (sameRecent(previous, trace, refreshMs)) return null;
  const last = { ...stored.last, [p]: trace };
  const failed = { ...stored.failed };
  if (!trace.ok) {
    // The last trace is the last failure now: no second copy.
    delete failed[p];
  } else if (previous && !previous.ok) {
    failed[p] = previous;
  }
  return { last, failed };
}

/** Bytes of the stored form (UTF-16 code units: close enough for a bound). */
function sizeOf(stored: StoredTraces): number {
  return JSON.stringify(stored).length;
}

/** `stored` cut to `maxBytes`: old failures go first, then the oldest last traces. */
export function boundTraces(stored: StoredTraces, maxBytes = MAX_TRACE_BYTES): StoredTraces {
  const out: StoredTraces = { last: { ...stored.last }, failed: { ...stored.failed } };
  while (sizeOf(out) > maxBytes) {
    const pool = Object.keys(out.failed).length > 0 ? out.failed : out.last;
    const entries = Object.entries(pool) as [TraceSubject, ReadTrace][];
    if (entries.length === 0) break;
    const [oldest] = entries.reduce((a, b) => (b[1].at < a[1].at ? b : a));
    delete pool[oldest];
  }
  return out;
}

/** Stored traces rebuilt from storage, keeping only valid entries filed under their own subject. */
export function sanitizeStoredTraces(raw: unknown): StoredTraces {
  const out = emptyTraces();
  if (typeof raw !== 'object' || raw === null) return out;
  const r = raw as Record<string, unknown>;
  for (const kind of ['last', 'failed'] as const) {
    const group = r[kind];
    if (typeof group !== 'object' || group === null) continue;
    for (const [subject, value] of Object.entries(group as Record<string, unknown>)) {
      const trace = sanitizeTrace(value);
      if (trace && trace.provider === subject) out[kind][trace.provider] = trace;
    }
  }
  return out;
}
