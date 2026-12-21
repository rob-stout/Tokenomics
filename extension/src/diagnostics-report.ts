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
import { getLastFailedTraces, getLastTraces } from './read-trace';
import { isFailure, type ReadTrace, type TraceStep, type TraceSubject } from './read-trace-core';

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

/** One traced read as the report shows it. */
export interface ReadSummary {
  /** Whether the read as a whole worked. Only a failed read has its first failing step marked. */
  ok: boolean;
  /** "3 min ago". */
  age: string;
  /** What started it ("alarm", "refresh", …). */
  trigger: string;
  steps: ReadTraceStep[];
}

/** A read trace as `reportFromState` takes it: steps, outcome, when and why. */
export interface TraceInput {
  ok: boolean;
  /** Epoch ms (to the minute). */
  at: number;
  trigger: string;
  steps: readonly ReadTraceStep[];
}

export interface ProviderDiagnostics {
  id: ProviderId;
  name: string;
  enabled: boolean;
  /** Who reads it: this extension, or the Mac app (coding tools). */
  readBy: 'extension' | 'mac-app';
  hasReading: boolean;
  /** "3 min ago", or null without a reading. */
  readingAge: string | null;
  signedOut: boolean;
  backoffActive: boolean;
  siteAccess: SiteAccess;
  /** The last traced read. */
  lastRead?: ReadSummary;
  /** The last failed read, when a later one worked. */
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
  /** Last read trace per provider, and `mac-sync`. */
  traces?: Partial<Record<TraceSubject, TraceInput>>;
  /** Last failed trace per provider (shown when the last read worked). */
  failedTraces?: Partial<Record<TraceSubject, TraceInput>>;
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
  const [last, failed] = await Promise.all([getLastTraces().catch(() => ({})), getLastFailedTraces().catch(() => ({}))]);
  return reportFromState({
    now: Date.now(),
    manifestVersion: browser.runtime.getManifest().version,
    userAgent: navigator.userAgent,
    safariBuild: SAFARI_BUILD,
    storage,
    missingSiteAccess: missing,
    traces: traceInputs(last),
    failedTraces: traceInputs(failed),
  });
}

function stepInput(s: TraceStep): ReadTraceStep {
  const extras: string[] = [];
  if (s.detail !== undefined) extras.push(String(s.detail));
  if (s.ms !== undefined) extras.push(`${s.ms} ms`);
  return { step: s.step, result: s.result, ok: !isFailure(s.result), ...(extras.length > 0 ? { detail: extras.join(', ') } : {}) };
}

/** read-trace.ts's traces in the report's own terms. Exported for tests. */
export function traceInputs(traces: Partial<Record<TraceSubject, ReadTrace>>): Partial<Record<TraceSubject, TraceInput>> {
  const out: Partial<Record<TraceSubject, TraceInput>> = {};
  for (const [subject, t] of Object.entries(traces) as [TraceSubject, ReadTrace][]) {
    out[subject] = { ok: t.ok, at: t.at, trigger: t.trigger, steps: t.steps.map(stepInput) };
  }
  return out;
}

// ── Building (pure) ───────────────────────────────────────────────

export function reportFromState(state: DiagnosticsState): DiagnosticsReport {
  const { storage, now } = state;
  const visibility = asRecord(storage['providerVisibility']);
  const native = asRecord(storage['nativeSnapshots']);

  const providers = PROVIDERS.map((id): ProviderDiagnostics => {
    const keys = PROVIDER_STATUS_KEYS[id];
    const capturedAt = keys
      ? numberField(storage[keys.snapshot], 'capturedAt')
      : dateField(native[id], 'capturedAt');
    const backoffUntil = keys?.backoff ? numberField(storage[keys.backoff], 'until') : null;
    const lastRead = readSummary(state.traces?.[id], now);
    const failedRead = lastRead?.ok ? readSummary(state.failedTraces?.[id], now) : undefined;
    return {
      id,
      name: PROVIDER_META[id].displayName,
      enabled: asRecord(visibility[id])['enabled'] !== false,
      readBy: keys ? 'extension' : 'mac-app',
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
      ...(failedRead ? { lastFailedRead: failedRead } : {}),
    };
  });
  const macSyncRead = readSummary(state.traces?.['mac-sync'], now);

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

function readSummary(input: TraceInput | undefined, now: number): ReadSummary | undefined {
  if (!input) return undefined;
  return {
    ok: input.ok === true,
    age: ageText(Math.max(0, now - input.at)),
    trigger: scrubTraceText(input.trigger),
    steps: input.steps.map(scrubStep),
  };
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
  if (read.ok) return null;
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

function readLines(heading: string, read: ReadSummary): string[] {
  const failed = firstFailedStep(read);
  return [
    `  ${heading} (${read.age}, ${read.trigger}): ${read.ok ? 'worked' : 'failed'}`,
    ...read.steps.map((s, i) => {
      const detail = s.detail ? ` (${s.detail})` : '';
      return `    ${i + 1}. ${s.step}: ${s.result}${detail}${s === failed ? '  ← first failure' : ''}`;
    }),
  ];
}

/** The plain-text report the user sees, copies and can paste into an issue. */
export function formatDiagnosticsReport(report: DiagnosticsReport): string {
  const created = report.createdAt.replace('T', ' ').replace(/:\d\d\.\d{3}Z$/, ' UTC');
  const lines = [
    'Tokenomics extension problem report',
    `Created: ${created}`,
    '',
    `Extension: ${report.extensionVersion}`,
    `Browser: ${browserText(report.browser)}`,
    `Build: ${BUILD_NAMES[report.buildTarget]}`,
    `Consent: ${report.consentGiven ? 'given' : 'not given'}`,
    `Mac app sync: ${macSyncText(report.macSync)}`,
    ...(report.macSyncRead ? readLines('Last sync', report.macSyncRead) : []),
    '',
    'Providers:',
  ];
  for (const p of report.providers) {
    lines.push(providerLine(p));
    if (p.lastRead) lines.push(...readLines('Last read', p.lastRead));
    if (p.lastFailedRead) lines.push(...readLines('Last failed read', p.lastFailedRead));
  }
  return lines.join('\n');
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
 * `limit`. Past it, whole lines come off the end of the report (a cut never
 * lands inside an escape sequence or a character) and a note says so.
 */
export function githubIssueUrl(report: DiagnosticsReport, reportText: string, limit = ISSUE_URL_LIMIT): string {
  const build = (body: string) =>
    `${NEW_ISSUE_URL}?title=${encodeURIComponent(issueTitle(report))}&body=${encodeURIComponent(body)}`;
  let url = build(issueBody(reportText));
  if (url.length <= limit) return url;
  const lines = reportText.split('\n');
  while (lines.length > 0) {
    lines.pop();
    url = build(issueBody([...lines, SHORTENED_NOTE].join('\n')));
    if (url.length <= limit) return url;
  }
  return build(issueBody(SHORTENED_NOTE));
}
