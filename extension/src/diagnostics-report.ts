/**
 * The "Report a problem" report (Settings › Extras). Describes the extension's
 * state so a bug report can be read without screenshots, and never carries
 * anything about the person: no usage numbers, plan names, emails, org ids,
 * tokens, cookies, API keys or URLs with ids.
 *
 * That guarantee is structural. `reportFromState` copies no string out of
 * storage: every field is a boolean, an enum, a coarse age ("3 min ago"), a
 * version that must look like one, or a provider's display name from our own
 * table. The one free-text input, a provider's read trace, is scrubbed
 * (`scrubTraceText`) before it is kept. The report is only ever shown to the
 * user, who copies it or opens a GitHub issue with it themselves.
 */

import browser from 'webextension-polyfill';
import type { BridgeState } from './bridge';
import { isConsentGranted, CONSENT_KEY } from './consent-state';
import { bridgeBannerKind } from './popup/popup-logic';
import { missingOrigins, PROVIDER_ORIGINS, SAFARI_BUILD } from './site-access';
import { PROVIDER_STATUS_KEYS } from './storage';
import { PROVIDERS, PROVIDER_META, type ProviderId } from './types';
import { getTraceRecords, type TraceRecords } from './read-trace';
import { isGateResult, lastSeen, stepFails, type ReadTrace, type TraceStep, type TraceSubject } from './read-trace-core';

// ── Types ─────────────────────────────────────────────────────────

/** Chrome and Edge ship the same build; Safari has its own. */
export type BuildTarget = 'chromium' | 'safari';

export type BrowserName = 'Chrome' | 'Edge' | 'Opera' | 'Safari' | 'Firefox' | 'Other';

export interface BrowserInfo {
  name: BrowserName;
  /** Major version only: enough to reproduce, too coarse to identify anyone. */
  majorVersion: number | null;
}

export type MacSyncState =
  | { kind: 'connected'; macAppVersion: string | null }
  | { kind: 'never' }
  | { kind: 'no-mac-app' }
  | { kind: 'not-recent'; lastSync: string }
  | { kind: 'error'; error: 'host-refused' | 'mac-app-not-running' | 'unstable' };

/** Safari asks site by site; Chrome and Edge grant every site at install. */
export type SiteAccess = 'granted' | 'missing' | 'not-applicable';

/**
 * One step of a read (read-trace.ts). `ok` says whether the step passed
 * (`ok` and `skipped` do); when a producer leaves it out, a result that
 * doesn't start with "ok" counts as a failure. `detail`: a count, a
 * duration or a fixed label.
 */
export interface ReadTraceStep {
  step: string;
  result: string;
  ok?: boolean;
  detail?: string;
}

/** How a traced read ended (read-trace-core.ts TraceOutcome). */
export type ReadOutcomeKind = 'ok' | 'failed' | 'not-attempted';

/** One traced read as the report shows it. */
export interface ReadSummary {
  /** `outcome === 'ok'`. Only a failed read has its first failing step marked. */
  ok: boolean;
  /** Always set by this module; absent only in hand-built summaries (then `ok` decides). */
  outcome?: ReadOutcomeKind;
  /** Not attempted: the gate it stopped at, in words ("no tab open"). */
  reason?: string;
  /** "3 min ago" (the last time a read of this shape happened). */
  age: string;
  /** What started it ("alarm", "refresh", …). */
  trigger: string;
  steps: ReadTraceStep[];
}

/** A read trace as `reportFromState` takes it: steps, outcome, when and why. */
export interface TraceInput {
  outcome: ReadOutcomeKind;
  /** Epoch ms (to the minute) it was last seen. */
  at: number;
  trigger: string;
  steps: readonly ReadTraceStep[];
}

/** Per provider: the last trace, the last attempted read and the last failure (read-trace.ts TraceRecords). */
export interface TraceInputs {
  last?: TraceInput;
  attempt?: TraceInput;
  failed?: TraceInput;
}

export interface ProviderDiagnostics {
  id: ProviderId;
  name: string;
  enabled: boolean;
  /** Who reads it: this extension, or the Mac app (coding tools). */
  readBy: 'extension' | 'mac-app';
  /** Mac-read pools only: whether the Mac app is connected right now. */
  macAppConnected?: boolean;
  hasReading: boolean;
  /** "3 min ago", or null without a reading. */
  readingAge: string | null;
  signedOut: boolean;
  backoffActive: boolean;
  siteAccess: SiteAccess;
  /** The last traced read, of any kind. */
  lastRead?: ReadSummary;
  /** The last attempted read, when the last one was not attempted. */
  lastAttempt?: ReadSummary;
  /** The last failed read, when neither of the above is it. */
  lastFailedRead?: ReadSummary;
}

export interface DiagnosticsReport {
  /** ISO time, to the minute. */
  createdAt: string;
  extensionVersion: string;
  browser: BrowserInfo;
  buildTarget: BuildTarget;
  consentGiven: boolean;
  macSync: MacSyncState;
  /** The last exchange with the Mac app, traced. */
  macSyncRead?: ReadSummary;
  providers: ProviderDiagnostics[];
}

/** Everything the report is built from, gathered by `buildDiagnosticsReport`. */
export interface DiagnosticsState {
  now: number;
  manifestVersion: string;
  userAgent: string;
  safariBuild: boolean;
  /** The storage.local keys listed by `diagnosticsStorageKeys`. */
  storage: Record<string, unknown>;
  /** Safari: providers with at least one site not yet allowed. */
  missingSiteAccess: ReadonlySet<ProviderId>;
  /** Read traces per provider, and `mac-sync`. */
  traces?: Partial<Record<TraceSubject, TraceInputs>>;
}

// ── Gathering (browser) ───────────────────────────────────────────

/** Only these keys are read; tokens and keys live elsewhere and are never asked for. */
export function diagnosticsStorageKeys(): string[] {
  const keys = [CONSENT_KEY, 'bridgeState', 'providerVisibility', 'nativeSnapshots'];
  for (const entry of Object.values(PROVIDER_STATUS_KEYS)) {
    if (!entry) continue;
    keys.push(entry.snapshot);
    if (entry.auth) keys.push(entry.auth);
    if (entry.backoff) keys.push(entry.backoff);
  }
  return keys;
}

/** The report for this browser right now. The one entry point the settings page uses. */
export async function buildDiagnosticsReport(): Promise<DiagnosticsReport> {
  const storage = await browser.storage.local.get(diagnosticsStorageKeys());
  const missing = new Set<ProviderId>();
  if (SAFARI_BUILD) {
    const providers = Object.keys(PROVIDER_ORIGINS) as ProviderId[];
    const results = await Promise.all(providers.map((p) => missingOrigins(p, browser.permissions)));
    providers.forEach((p, i) => {
      if ((results[i] ?? []).length > 0) missing.add(p);
    });
  }
  // A trace store that can't be read leaves the report without steps, never without a report.
  const records = await getTraceRecords().catch(() => ({}));
  return reportFromState({
    now: Date.now(),
    manifestVersion: browser.runtime.getManifest().version,
    userAgent: navigator.userAgent,
    safariBuild: SAFARI_BUILD,
    storage,
    missingSiteAccess: missing,
    traces: traceInputs(records),
  });
}

function stepInput(s: TraceStep): ReadTraceStep {
  const extras: string[] = [];
  if (s.detail !== undefined) extras.push(String(s.detail));
  if (s.ms !== undefined) extras.push(`${s.ms} ms`);
  if (s.tolerated) extras.unshift('tolerated');
  return { step: s.step, result: s.result, ok: !stepFails(s), ...(extras.length > 0 ? { detail: extras.join(', ') } : {}) };
}

function traceInput(t: ReadTrace): TraceInput {
  return { outcome: t.outcome, at: lastSeen(t), trigger: t.trigger, steps: t.steps.map(stepInput) };
}

/** read-trace.ts's traces in the report's own terms. Exported for tests. */
export function traceInputs(records: Partial<Record<TraceSubject, TraceRecords>>): Partial<Record<TraceSubject, TraceInputs>> {
  const out: Partial<Record<TraceSubject, TraceInputs>> = {};
  for (const [subject, r] of Object.entries(records) as [TraceSubject, TraceRecords][]) {
    const entry: TraceInputs = {};
    if (r.last) entry.last = traceInput(r.last);
    if (r.attempt) entry.attempt = traceInput(r.attempt);
    if (r.failed) entry.failed = traceInput(r.failed);
    out[subject] = entry;
  }
  return out;
}

// ── Building (pure) ───────────────────────────────────────────────

export function reportFromState(state: DiagnosticsState): DiagnosticsReport {
  const { storage, now } = state;
  const visibility = asRecord(storage['providerVisibility']);
  const native = asRecord(storage['nativeSnapshots']);

  const macAppConnected = macSyncState(storage['bridgeState'], now).kind === 'connected';
  const providers = PROVIDERS.map((id): ProviderDiagnostics => {
    const keys = PROVIDER_STATUS_KEYS[id];
    const capturedAt = keys
      ? numberField(storage[keys.snapshot], 'capturedAt')
      : dateField(native[id], 'capturedAt');
    const backoffUntil = keys?.backoff ? numberField(storage[keys.backoff], 'until') : null;
    const { lastRead, lastAttempt, lastFailedRead } = readSummaries(state.traces?.[id], now);
    return {
      id,
      name: PROVIDER_META[id].displayName,
      enabled: asRecord(visibility[id])['enabled'] !== false,
      readBy: keys ? 'extension' : 'mac-app',
      ...(keys ? {} : { macAppConnected }),
      hasReading: capturedAt !== null,
      readingAge: capturedAt !== null ? ageText(now - capturedAt) : null,
      signedOut: keys?.auth !== undefined && storage[keys.auth] === 'unauthenticated',
      backoffActive: backoffUntil !== null && backoffUntil > now,
      siteAccess: !state.safariBuild || !PROVIDER_ORIGINS[id]
        ? 'not-applicable'
        : state.missingSiteAccess.has(id)
          ? 'missing'
          : 'granted',
      ...(lastRead ? { lastRead } : {}),
      ...(lastAttempt ? { lastAttempt } : {}),
      ...(lastFailedRead ? { lastFailedRead } : {}),
    };
  });
  const macSyncRead = readSummary(state.traces?.['mac-sync']?.last, now);

  return {
    createdAt: new Date(Math.floor(now / 60_000) * 60_000).toISOString(),
    extensionVersion: safeVersion(state.manifestVersion) ?? 'unknown',
    browser: browserFromUserAgent(state.userAgent),
    buildTarget: state.safariBuild ? 'safari' : 'chromium',
    consentGiven: isConsentGranted(storage[CONSENT_KEY]),
    macSync: macSyncState(storage['bridgeState'], now),
    ...(macSyncRead ? { macSyncRead } : {}),
    providers,
  };
}

/** The gate a not-attempted read stopped at, in words. */
const GATE_REASONS: Record<string, string> = {
  'no-consent': 'no consent',
  backoff: 'waiting after a rate limit',
  'no-tab': 'no tab open',
  'tab-not-ready': 'the tab needs a reload',
  'no-access': 'site access not allowed',
  'no-credentials': 'not signed in on the site yet',
};

const OUTCOMES: readonly ReadOutcomeKind[] = ['ok', 'failed', 'not-attempted'];

function readSummary(input: TraceInput | undefined, now: number): ReadSummary | undefined {
  if (!input) return undefined;
  const outcome: ReadOutcomeKind = OUTCOMES.includes(input.outcome) ? input.outcome : 'failed';
  const steps = input.steps.map(scrubStep);
  const summary: ReadSummary = {
    ok: outcome === 'ok',
    outcome,
    age: ageText(Math.max(0, now - input.at)),
    trigger: scrubTraceText(input.trigger),
    steps,
  };
  if (outcome === 'not-attempted') {
    const gate = steps.find((s) => isGateResult(s.result));
    summary.reason = (gate && GATE_REASONS[gate.result]) ?? 'nothing to read';
  }
  return summary;
}

/** What the report shows for one provider: no trace twice. */
function readSummaries(input: TraceInputs | undefined, now: number) {
  const lastRead = readSummary(input?.last, now);
  const attemptInput = input?.last?.outcome === 'not-attempted' ? input.attempt : undefined;
  const lastAttempt = readSummary(attemptInput, now);
  const newest = attemptInput ?? input?.last;
  const failedInput = input?.failed && newest?.outcome !== 'failed' ? input.failed : undefined;
  return { lastRead, lastAttempt, lastFailedRead: readSummary(failedInput, now) };
}

/** Coarse on purpose: a bucket, never an exact time. */
export function ageText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

export function browserFromUserAgent(ua: string): BrowserInfo {
  const match = (re: RegExp): number | null => {
    const m = re.exec(ua);
    return m?.[1] ? Number(m[1]) : null;
  };
  // Order matters: Edge and Opera also say "Chrome", and Chrome also says "Safari".
  if (/Edg\//.test(ua)) return { name: 'Edge', majorVersion: match(/Edg\/(\d+)/) };
  if (/OPR\//.test(ua)) return { name: 'Opera', majorVersion: match(/OPR\/(\d+)/) };
  if (/Firefox\//.test(ua)) return { name: 'Firefox', majorVersion: match(/Firefox\/(\d+)/) };
  if (/Chrome\//.test(ua)) return { name: 'Chrome', majorVersion: match(/Chrome\/(\d+)/) };
  if (/Safari\//.test(ua)) return { name: 'Safari', majorVersion: match(/Version\/(\d+)/) };
  return { name: 'Other', majorVersion: null };
}

function macSyncState(raw: unknown, now: number): MacSyncState {
  if (!raw || typeof raw !== 'object') return { kind: 'never' };
  const state = raw as BridgeState;
  const kind = bridgeBannerKind(state, now);
  switch (kind) {
    case 'connected':
      return { kind: 'connected', macAppVersion: safeVersion(state.lastMacAppVersion) };
    case 'hostError':
      return { kind: 'error', error: 'host-refused' };
    case 'macNotRunning':
      return { kind: 'error', error: 'mac-app-not-running' };
    case 'unstable':
      return { kind: 'error', error: 'unstable' };
    default: {
      const last = typeof state.lastSuccessAt === 'number' ? state.lastSuccessAt : null;
      if (last === null) return { kind: 'never' };
      if (state.macAppRunning === false) return { kind: 'no-mac-app' };
      return { kind: 'not-recent', lastSync: ageText(now - last) };
    }
  }
}

/** "1.1.6" passes; anything else (or a string carrying other text) is dropped. */
function safeVersion(raw: unknown): string | null {
  return typeof raw === 'string' && /^\d{1,4}(\.\d{1,6}){0,3}$/.test(raw) ? raw : null;
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function numberField(raw: unknown, field: string): number | null {
  const value = asRecord(raw)[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function dateField(raw: unknown, field: string): number | null {
  const value = asRecord(raw)[field];
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

// ── Trace scrubbing ───────────────────────────────────────────────

const TRACE_TEXT_LIMIT = 120;

/**
 * Trace text comes from read code, which may quote an error or a URL. Keeps
 * what helps (a status code, a host, a step name) and removes what could
 * identify someone or leak a value.
 */
export function scrubTraceText(text: string): string {
  const scrubbed = text
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
    .replace(/\b(Bearer|Basic|Token)\s+\S+/gi, '$1 [redacted]')
    .replace(/https?:\/\/([^/\s?#]+)\S*/gi, '$1')
    .replace(/[A-Za-z0-9_\-+/=.]{24,}/g, '[redacted]')
    .replace(/\b\d+(\.\d+)?\s*%/g, '[n]%')
    .replace(/\s+/g, ' ')
    .trim();
  return scrubbed.length > TRACE_TEXT_LIMIT ? `${scrubbed.slice(0, TRACE_TEXT_LIMIT - 1)}…` : scrubbed;
}

function scrubStep(step: ReadTraceStep): ReadTraceStep {
  return {
    step: scrubTraceText(step.step),
    result: scrubTraceText(step.result),
    ...(typeof step.ok === 'boolean' ? { ok: step.ok } : {}),
    ...(typeof step.detail === 'string' ? { detail: scrubTraceText(step.detail) } : {}),
  };
}

/** The first failing step of a failed read, or null (a read that worked marks nothing). */
export function firstFailedStep(read: ReadSummary): ReadTraceStep | null {
  if (outcomeOf(read) !== 'failed') return null;
  return read.steps.find(stepFailed) ?? null;
}

function stepFailed(step: ReadTraceStep): boolean {
  return typeof step.ok === 'boolean' ? !step.ok : !/^ok\b/i.test(step.result.trim());
}

// ── Formatting ────────────────────────────────────────────────────

const BUILD_NAMES: Record<BuildTarget, string> = { chromium: 'Chrome/Edge', safari: 'Safari' };

function macSyncText(sync: MacSyncState): string {
  switch (sync.kind) {
    case 'connected':
      return sync.macAppVersion ? `connected (Mac app ${sync.macAppVersion})` : 'connected';
    case 'never':
      return 'never connected';
    case 'no-mac-app':
      return 'no Mac app on this computer';
    case 'not-recent':
      return `not connected (last sync ${sync.lastSync})`;
    case 'error':
      return {
        'host-refused': 'error: the Mac app refused the sync',
        'mac-app-not-running': 'error: the Mac app isn’t running',
        unstable: 'error: connection unstable',
      }[sync.error];
  }
}

function browserText(info: BrowserInfo): string {
  return info.majorVersion !== null ? `${info.name} ${info.majorVersion}` : info.name;
}

function providerLine(p: ProviderDiagnostics): string {
  const parts = [p.enabled ? 'shown' : 'hidden'];
  if (p.readBy === 'mac-app') parts.push('read by the Mac app');
  parts.push(p.readingAge ? `last reading ${p.readingAge}` : 'no reading');
  if (p.signedOut) parts.push('signed out');
  if (p.backoffActive) parts.push('waiting after a rate limit');
  if (p.siteAccess === 'missing') parts.push('site access not allowed');
  if (p.siteAccess === 'granted') parts.push('site access allowed');
  return `- ${p.name}: ${parts.join(', ')}`;
}

/** A report line, tagged for shortening the issue link. */
interface Line {
  text: string;
  /** Part of a failed read's step list up to its first failure: never cut from the link. */
  keep?: true;
}

/** How much detail the text carries. The full report is `0`; the issue link steps down when it's too long. */
export type ReportDetail = 0 | 1 | 2;

export interface FormatOptions {
  /** List hidden providers too (off by default: they are summarised in one line). */
  includeHidden?: boolean;
  /**
   * 0: everything. 1: reads that worked keep their one-line summary, not
   * their steps. 2: also older "Last failed read" blocks shrink to one line
   * naming the first failure.
   */
  detail?: ReportDetail;
}

function outcomeOf(read: ReadSummary): ReadOutcomeKind {
  return read.outcome ?? (read.ok ? 'ok' : 'failed');
}

function outcomeText(read: ReadSummary): string {
  const outcome = outcomeOf(read);
  if (outcome === 'not-attempted') return `not attempted (${read.reason ?? 'nothing to read'})`;
  return outcome === 'ok' ? 'worked' : 'failed';
}

function readLines(heading: string, read: ReadSummary, showSteps: boolean): Line[] {
  const failed = firstFailedStep(read);
  const head = `  ${heading} (${read.age}, ${read.trigger}): ${outcomeText(read)}`;
  // A not-attempted read never reached the site: its one line says why.
  if (outcomeOf(read) === 'not-attempted') return [{ text: head }];
  if (!showSteps) {
    const at = failed ? `, at ${failed.step} (${failed.result})` : '';
    return [{ text: `${head}${at}` }];
  }
  const failedIndex = failed ? read.steps.indexOf(failed) : -1;
  return [
    { text: head, ...(failed ? { keep: true as const } : {}) },
    ...read.steps.map((s, i): Line => {
      const detail = s.detail ? ` (${s.detail})` : '';
      const text = `    ${i + 1}. ${s.step}: ${s.result}${detail}${i === failedIndex ? '  ← first failure' : ''}`;
      return i <= failedIndex ? { text, keep: true } : { text };
    }),
  ];
}

function reportLines(report: DiagnosticsReport, { includeHidden = false, detail = 0 }: FormatOptions): Line[] {
  const created = report.createdAt.replace('T', ' ').replace(/:\d\d\.\d{3}Z$/, ' UTC');
  const steps = (read: ReadSummary) => outcomeOf(read) === 'failed' || detail < 1;
  const lines: Line[] = [
    'Tokenomics extension problem report',
    `Created: ${created}`,
    '',
    `Extension: ${report.extensionVersion}`,
    `Browser: ${browserText(report.browser)}`,
    `Build: ${BUILD_NAMES[report.buildTarget]}`,
    `Consent: ${report.consentGiven ? 'given' : 'not given'}`,
    `Mac app sync: ${macSyncText(report.macSync)}`,
  ].map((text) => ({ text, keep: true as const }));
  if (report.macSyncRead) lines.push(...readLines('Last sync', report.macSyncRead, steps(report.macSyncRead)));
  lines.push({ text: '' }, { text: 'Providers:', keep: true });
  const listed = includeHidden ? report.providers : report.providers.filter((p) => p.enabled);
  for (const p of listed) {
    const failing = [p.lastRead, p.lastAttempt].some((r) => r !== undefined && outcomeOf(r) === 'failed');
    lines.push({ text: providerLine(p), ...(failing ? { keep: true as const } : {}) });
    if (p.lastRead) lines.push(...readLines('Last read', p.lastRead, steps(p.lastRead)));
    if (p.lastAttempt) lines.push(...readLines('Last attempt', p.lastAttempt, steps(p.lastAttempt)));
    // An older failure (the newest read didn't fail): one line once the link needs room.
    if (p.lastFailedRead) lines.push(...readLines('Last failed read', p.lastFailedRead, detail < 2));
  }
  const hidden = report.providers.length - listed.length;
  if (hidden > 0) lines.push({ text: `(${hidden} hidden provider${hidden === 1 ? '' : 's'} not listed)` });
  return lines;
}

/** The plain-text report the user sees, copies and can paste into an issue. Hidden providers are summarised unless asked for. */
export function formatDiagnosticsReport(report: DiagnosticsReport, options: FormatOptions = {}): string {
  return reportLines(report, options)
    .map((l) => l.text)
    .join('\n');
}

// ── GitHub issue link ─────────────────────────────────────────────

export const NEW_ISSUE_URL = 'https://github.com/rob-stout/Tokenomics/issues/new';

/** Long issue links get cut off by browsers and GitHub; this keeps well clear. */
export const ISSUE_URL_LIMIT = 6_000;

const SHORTENED_NOTE = '… (shortened to fit the link; use Copy report for the full text)';

export function issueTitle(report: DiagnosticsReport): string {
  return `Extension ${report.extensionVersion} (${report.browser.name}): `;
}

function issueBody(reportText: string): string {
  return `What went wrong?\n\n\n\nReport:\n\`\`\`\n${reportText}\n\`\`\`\n`;
}

/**
 * A "new issue" link with the title and report filled in, never longer than
 * `limit`. The text the user saw goes in when it fits. Otherwise it shrinks
 * in order: step lists of reads that worked go (their one-line summary
 * stays), then older "Last failed read" blocks shrink to one line, then
 * whole lines come off the end, but never the header or a failing read's
 * steps up to its first failure (those go last, if nothing else fits). A
 * note says the text was shortened.
 */
export function githubIssueUrl(
  report: DiagnosticsReport,
  reportText: string,
  limit = ISSUE_URL_LIMIT,
  options: Pick<FormatOptions, 'includeHidden'> = {},
): string {
  const build = (body: string) =>
    `${NEW_ISSUE_URL}?title=${encodeURIComponent(issueTitle(report))}&body=${encodeURIComponent(body)}`;
  const fits = (text: string) => build(issueBody(text)).length <= limit;
  if (fits(reportText)) return build(issueBody(reportText));
  const shortened = (lines: readonly Line[]) => [...lines.map((l) => l.text), SHORTENED_NOTE].join('\n');
  let lines: Line[] = [];
  for (const detail of [1, 2] as const) {
    lines = reportLines(report, { ...options, detail });
    if (fits(shortened(lines))) return build(issueBody(shortened(lines)));
  }
  // Cut from the end: lines nobody needs first, then (only if it still won't fit) anything.
  for (const pass of ['spare', 'any'] as const) {
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (pass === 'spare' && lines[i]?.keep) continue;
      lines.splice(i, 1);
      if (fits(shortened(lines))) return build(issueBody(shortened(lines)));
    }
  }
  return build(issueBody(SHORTENED_NOTE));
}
