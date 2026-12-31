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
  'ping',
  'ask',
  'reattach',
  'page-consent',
  'main-world',
  'read',
  'relay',
  // A tab no copy answered, read once from the background (one-shot.ts)
  'one-shot',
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
  // A page reader's tab has no live copy and couldn't be given one (repaired
  // and still silent, or out of repairs): reloading the tab fixes it.
  'needs-reload',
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
  /**
   * A failure the read expects and works around (an optional endpoint the
   * plan doesn't have, a late answer whose reading still arrived). Never the
   * first failure, never makes the read fail.
   */
  tolerated?: true;
}

/**
 * How a read ended:
 * - `ok`: it was attempted and got its numbers (or knew there were none);
 * - `failed`: it was attempted and something went wrong;
 * - `not-attempted`: it stopped at a gate before reaching the site (no
 *   consent, rate-limit backoff, no tab, no credentials, no site access).
 *   Neither a success nor a failure: it never replaces a kept failure.
 */
export type TraceOutcome = 'ok' | 'failed' | 'not-attempted';
const OUTCOMES: readonly TraceOutcome[] = ['ok', 'failed', 'not-attempted'];

export interface ReadTrace {
  provider: TraceSubject;
  trigger: TraceTrigger;
  /** When the read ended, rounded down to the minute. */
  at: number;
  /**
   * When a read of the same shape last happened (to the minute), if later
   * than `at`: repeats aren't stored as new traces, only this time moves.
   */
  seen?: number;
  /** The whole read. */
  ms: number;
  outcome: TraceOutcome;
  /** `outcome === 'ok'` (kept for readers that only ask "did it work"). */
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
  if (r.tolerated === true && isFailure(step.result)) step.tolerated = true;
  return step;
}

/** A whole trace rebuilt from known words only (stored data is checked the same way). */
export function sanitizeTrace(raw: unknown): ReadTrace | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!isTraceSubject(r.provider) || !isTraceTrigger(r.trigger)) return null;
  const at = safeMinute(r.at);
  if (at === undefined || typeof r.ok !== 'boolean' || !Array.isArray(r.steps)) return null;
  // Traces stored before `outcome` existed: ok or failed.
  const outcome: TraceOutcome = OUTCOMES.includes(r.outcome as TraceOutcome) ? (r.outcome as TraceOutcome) : r.ok ? 'ok' : 'failed';
  if ((outcome === 'ok') !== r.ok) return null;
  const steps = r.steps
    .slice(0, MAX_TRACE_STEPS)
    .map(sanitizeStep)
    .filter((s): s is TraceStep => s !== null);
  const trace: ReadTrace = { provider: r.provider, trigger: r.trigger, at, ms: safeNumber(r.ms) ?? 0, outcome, ok: r.ok, steps };
  const seen = safeMinute(r.seen);
  if (seen !== undefined && seen > at) trace.seen = seen;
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

const GATE_RESULTS: ReadonlySet<TraceResult> = new Set<TraceResult>(['no-consent', 'backoff', 'no-tab', 'tab-not-ready', 'no-access', 'no-credentials']);

/**
 * A result that means the read stopped before reaching the site: no consent,
 * a rate-limit backoff, no tab open (or one that needs a reload), no site
 * access, no credentials yet. Such a read was not attempted, so it is not a
 * failure. For the settings status line and the report.
 */
export function isGateResult(result: string): boolean {
  return GATE_RESULTS.has(result as TraceResult);
}

/** A step that makes the read fail: a failure kind that is neither a gate nor tolerated. */
export function stepFails(step: TraceStep): boolean {
  return isFailure(step.result) && !step.tolerated && !isGateResult(step.result);
}

/** How a trace ended (`ok`, `failed` or `not-attempted`). */
export function traceOutcomeKind(trace: Pick<ReadTrace, 'outcome'>): TraceOutcome {
  return trace.outcome;
}

/** The gate a not-attempted read stopped at, if a step names one. */
export function gateStep(trace: ReadTrace): TraceStep | undefined {
  return trace.steps.find((s) => isGateResult(s.result));
}

/** Index of the first failing step of a failed trace; null for any other. */
export function firstFailureIndex(trace: ReadTrace): number | null {
  if (trace.outcome !== 'failed') return null;
  const i = trace.steps.findIndex(stepFails);
  return i === -1 ? null : i;
}

/** The outcome the steps alone say: a real failure fails; else a gate means not attempted; else ok. */
export function outcomeOfSteps(steps: readonly TraceStep[]): TraceOutcome {
  if (steps.some(stepFails)) return 'failed';
  if (steps.some((s) => isGateResult(s.result))) return 'not-attempted';
  return 'ok';
}

// ── Recorder ───────────────────────────────────────────────────────────────

export interface TraceRecorder {
  readonly provider: TraceSubject;
  /** `tolerated`: a failure the read expects and works around (see TraceStep). */
  step(step: TraceStepName, result: TraceResult, detail?: TraceDetail, ms?: number, tolerated?: boolean): TraceRecorder;
  /** The last step recorded, if any. */
  last(): TraceStep | undefined;
  /** Whether a step failed for real so far (not a gate, not tolerated). */
  hasFailure(): boolean;
  /** The first step that failed for real, if any. */
  firstFailure(): TraceStep | undefined;
  /** The steps so far (a copy). */
  steps(): TraceStep[];
  /** Says how the read ended when the steps alone don't. `true`/`false` are ok/failed. */
  outcome(outcome: boolean | TraceOutcome): void;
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
  let explicit: TraceOutcome | null = null;
  let done = false;
  const recorder: TraceRecorder = {
    provider,
    step(step, result, detail, ms, tolerated) {
      if (done) return recorder;
      if (steps.length >= MAX_TRACE_STEPS) {
        truncated = true;
        return recorder;
      }
      const clean = sanitizeStep({ step, result, detail, ms, tolerated });
      if (clean) steps.push(clean);
      return recorder;
    },
    last: () => steps[steps.length - 1],
    hasFailure: () => steps.some(stepFails),
    firstFailure: () => steps.find(stepFails),
    steps: () => [...steps],
    outcome(outcome) {
      explicit = outcome === true ? 'ok' : outcome === false ? 'failed' : outcome;
    },
    end() {
      if (done) return null;
      done = true;
      const end = now();
      const outcome = explicit ?? outcomeOfSteps(steps);
      const trace: ReadTrace = {
        provider,
        trigger,
        at: roundToMinute(end),
        ms: safeNumber(end - startedAt) ?? 0,
        outcome,
        ok: outcome === 'ok',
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
  if (s.tolerated) extras.push('tolerated');
  if (s.detail !== undefined) extras.push(String(s.detail));
  if (s.ms !== undefined) extras.push(`${s.ms} ms`);
  return extras.length > 0 ? `${s.step} ${s.result} (${extras.join(', ')})` : `${s.step} ${s.result}`;
}

/**
 * The log line's text for a trace with no steps. Unique to formatTraceLine,
 * so check-trace-bundles.mjs can tell the formatter was dropped from a
 * bundle (it must be absent outside --diagnostics builds).
 */
export const TRACE_LINE_EMPTY = 'trace line: no steps recorded';

/**
 * `trace claude (alarm, failed): 1 consent ok · 2 tab ok (2) · 3 usage
 * http-403 (88 ms) ← first failure · 4 parse skipped (412 ms)`.
 */
export function formatTraceLine(trace: ReadTrace): string {
  const failedAt = firstFailureIndex(trace);
  const steps = trace.steps.map((s, i) => `${i + 1} ${describeStep(s)}${i === failedAt ? ' ← first failure' : ''}`);
  if (trace.truncated) steps.push('…');
  const body = steps.length > 0 ? steps.join(' · ') : TRACE_LINE_EMPTY;
  return `trace ${trace.provider} (${trace.trigger}, ${trace.outcome}): ${body} (${trace.ms} ms)`;
}

// ── Keeping the last traces (pure; persisted by read-trace.ts) ─────────────

/**
 * Per subject, at most three traces, none stored twice:
 * - `last`: the last trace of any kind;
 * - `attempt`: the last attempted read (ok or failed), only while `last` is
 *   a not-attempted one, so "no tab open" doesn't hide how the last real
 *   read went;
 * - `failed`: the last failed read, only when neither of the above is it,
 *   so a success (or a gate) doesn't hide an intermittent failure.
 */
export interface StoredTraces {
  last: Partial<Record<TraceSubject, ReadTrace>>;
  attempt: Partial<Record<TraceSubject, ReadTrace>>;
  failed: Partial<Record<TraceSubject, ReadTrace>>;
}

export const emptyTraces = (): StoredTraces => ({ last: {}, attempt: {}, failed: {} });

/** A repeat of the same shape within this time isn't written again. */
export const TRACE_REFRESH_MS = 30 * MINUTE_MS;
/** The stored traces' JSON stays under this. */
export const MAX_TRACE_BYTES = 16_384;

/**
 * What makes two traces the same for storage: outcome and each step's name
 * and result (timings vary), plus the trigger for providers. The Mac sync
 * alternates triggers (`reading`, `alarm`) with nothing else changing.
 */
export function traceShape(trace: ReadTrace): string {
  const steps = trace.steps.map((s) => `${s.step}:${s.result}${s.tolerated ? '~' : ''}`);
  const trigger = trace.provider === 'mac-sync' ? '' : trace.trigger;
  return [trigger, trace.outcome, ...steps].join('|');
}

/** When a trace was last seen: its `seen` time, else its end. */
export function lastSeen(trace: ReadTrace): number {
  return trace.seen ?? trace.at;
}

/**
 * `stored` with `trace` added, or null when nothing changed materially (the
 * same shape as the last one, written less than `refreshMs` ago; see
 * touchTrace for its time).
 */
export function mergeTrace(stored: StoredTraces, trace: ReadTrace, refreshMs = TRACE_REFRESH_MS): StoredTraces | null {
  const p = trace.provider;
  const previous = stored.last[p];
  if (previous !== undefined && traceShape(previous) === traceShape(trace) && trace.at - previous.at < refreshMs) return null;
  const last = { ...stored.last, [p]: trace };
  const attempt = { ...stored.attempt };
  const failed = { ...stored.failed };
  // The last real read before this one.
  const priorAttempt = previous && previous.outcome !== 'not-attempted' ? previous : stored.attempt[p];
  if (trace.outcome === 'not-attempted') {
    // A gate replaces nothing that matters: the last real read stays.
    if (priorAttempt) attempt[p] = priorAttempt;
  } else {
    delete attempt[p];
    if (trace.outcome === 'failed') delete failed[p];
    else if (priorAttempt?.outcome === 'failed') failed[p] = priorAttempt;
  }
  // A failed attempt kept under `attempt` is the last failure: no second copy.
  if (attempt[p]?.outcome === 'failed') delete failed[p];
  return { last, attempt, failed };
}

/**
 * A repeat that mergeTrace didn't store: `stored` with the last trace's
 * `seen` time moved to the repeat's, or null when it hasn't moved.
 */
export function touchTrace(stored: StoredTraces, trace: ReadTrace): StoredTraces | null {
  const previous = stored.last[trace.provider];
  if (!previous || traceShape(previous) !== traceShape(trace) || trace.at <= lastSeen(previous)) return null;
  return { ...stored, last: { ...stored.last, [trace.provider]: { ...previous, seen: trace.at } } };
}

/** Bytes of the stored form (UTF-16 code units: close enough for a bound). */
function sizeOf(stored: StoredTraces): number {
  return JSON.stringify(stored).length;
}

/** `stored` cut to `maxBytes`: old failures go first, then old attempts, then the oldest last traces. */
export function boundTraces(stored: StoredTraces, maxBytes = MAX_TRACE_BYTES): StoredTraces {
  const out: StoredTraces = { last: { ...stored.last }, attempt: { ...stored.attempt }, failed: { ...stored.failed } };
  while (sizeOf(out) > maxBytes) {
    const pool = [out.failed, out.attempt, out.last].find((g) => Object.keys(g).length > 0);
    if (!pool) break;
    const entries = Object.entries(pool) as [TraceSubject, ReadTrace][];
    const [oldest] = entries.reduce((a, b) => (b[1].at < a[1].at ? b : a));
    delete pool[oldest];
  }
  return out;
}

/** Per provider: what the report shows. */
export interface TraceRecords {
  /** The last trace of any kind. */
  last?: ReadTrace;
  /** The last attempted read (ok or failed): the last trace, or the one before a run of not-attempted ones. */
  attempt?: ReadTrace;
  /** The last failed read. */
  failed?: ReadTrace;
}

/** Per provider: last, last attempted and last failed trace, none twice. Pure. */
export function traceRecords(stored: StoredTraces): Partial<Record<TraceSubject, TraceRecords>> {
  const out: Partial<Record<TraceSubject, TraceRecords>> = {};
  const subjects = new Set([...Object.keys(stored.last), ...Object.keys(stored.attempt), ...Object.keys(stored.failed)]) as Set<TraceSubject>;
  for (const subject of subjects) {
    const last = stored.last[subject];
    const attempt = last && last.outcome !== 'not-attempted' ? last : stored.attempt[subject];
    const failed = attempt?.outcome === 'failed' ? attempt : stored.failed[subject];
    const entry: TraceRecords = {};
    if (last) entry.last = last;
    if (attempt) entry.attempt = attempt;
    if (failed) entry.failed = failed;
    out[subject] = entry;
  }
  return out;
}

/** Stored traces rebuilt from storage, keeping only valid entries filed under their own subject. */
export function sanitizeStoredTraces(raw: unknown): StoredTraces {
  const out = emptyTraces();
  if (typeof raw !== 'object' || raw === null) return out;
  const r = raw as Record<string, unknown>;
  for (const kind of ['last', 'attempt', 'failed'] as const) {
    const group = r[kind];
    if (typeof group !== 'object' || group === null) continue;
    for (const [subject, value] of Object.entries(group as Record<string, unknown>)) {
      const trace = sanitizeTrace(value);
      if (trace && trace.provider === subject) out[kind][trace.provider] = trace;
    }
  }
  return out;
}
