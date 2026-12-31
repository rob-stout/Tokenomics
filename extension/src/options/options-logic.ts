/**
 * Pure business logic for the options page — no DOM, no browser APIs.
 * Extracted so unit tests can import without pulling in webextension-polyfill.
 */

import { macRequirement } from '../requirements';
import type { ProviderOrderSetting, ProviderVisibilitySetting } from '../bridge-types';
import { stampUserOrder } from '../provider-order';
import { scheduleBridgeSend, type BridgeSendReason } from '../bridge';
import { isProviderId, PROVIDER_META, type ProviderId } from '../types';
import { siteFor } from '../popup/popup-logic';
import { toWireDate } from '../wire-date';
import type { ProviderDiagnostics, ReadOutcomeKind, ReadSummary } from '../diagnostics-report';
import { isGateResult } from '../read-trace-core';
import type { CompanyKey } from './connections-layout';

function isCompanyKey(value: string | undefined): value is CompanyKey {
  return value === 'openai' || value === 'google' || value === 'xai';
}

/** Raw chrome.storage.local.set wrapper — injected so tests can mock it. */
export type StorageSetter = (
  map: Record<string, ProviderVisibilitySetting>,
) => Promise<void>;

/** Bridge send trigger — injected so tests can count invocations without needing to spy on bundled exports. */
export type BridgeSender = (reason: BridgeSendReason) => void;

/**
 * Toggle a single provider's enabled state. Writes the updated map using
 * the provided storage setter and schedules a bridge send so the Mac app
 * stays in sync.
 *
 * `sendBridge` defaults to `scheduleBridgeSend` from bridge.ts so callers
 * in production don't need to pass it. Tests inject a spy instead.
 *
 * Returns the updated visibility map.
 */
export async function applyVisibilityToggle(
  providerId: ProviderId,
  enabled: boolean,
  existingMap: Record<string, ProviderVisibilitySetting>,
  setStorage: StorageSetter,
  sendBridge: BridgeSender = scheduleBridgeSend,
): Promise<Record<string, ProviderVisibilitySetting>> {
  const updated: Record<string, ProviderVisibilitySetting> = {
    ...existingMap,
    [providerId]: {
      enabled,
      // Whole seconds, like the Mac writes them, so same-second stamps compare equal.
      lastChangedAt: toWireDate(Date.now()) ?? new Date().toISOString(),
    },
  };
  await setStorage(updated);
  sendBridge('settings');
  return updated;
}

/**
 * Save a user reorder: stamp it (so it beats an older Mac order), store it, and
 * schedule a bridge send. Returns the stored setting.
 */
export async function applyOrderChange(
  order: readonly ProviderId[],
  previous: ProviderOrderSetting | undefined,
  setStorage: (setting: ProviderOrderSetting) => Promise<void>,
  sendBridge: BridgeSender = scheduleBridgeSend,
): Promise<ProviderOrderSetting> {
  const setting = stampUserOrder(order, previous);
  await setStorage(setting);
  sendBridge('settings');
  return setting;
}

/**
 * A provider's one-line status for its settings page: when it was last read
 * and, if something is in the way, what it is and what to do, in plain words.
 * The raw read steps stay in the problem report.
 */
export function providerStatusLine(p: ProviderDiagnostics): string {
  const problem = currentProblem(p);
  // Never read and simply not signed in: a calm fact, not an error.
  if (!p.readingAge && problem && PROBLEM_BY_RESULT[problem] === 'signed-out') return 'Not signed in';
  const parts: string[] = [];
  if (p.readingAge) {
    parts.push(p.readBy === 'mac-app' ? `Last read ${p.readingAge} by the Mac app` : `Last read ${p.readingAge}`);
  } else if (p.readBy === 'mac-app') {
    // Without the Mac app, say what's needed (the row links to it); with it, the pool isn't set up there.
    parts.push(p.macAppConnected === false ? (macRequirement(p.id)?.phrase ?? 'Needs the Mac app') : 'Not set up in the Mac app');
  } else {
    parts.push('Not read yet');
  }
  if (problem) parts.push(readProblemText(problem, p.id));
  return parts.join(' · ');
}

function outcomeOf(read: ReadSummary): ReadOutcomeKind {
  return read.outcome ?? (read.ok ? 'ok' : 'failed');
}

/** The first step that failed for real (gates and tolerated steps count as ok). */
function failedResult(read: ReadSummary): string {
  return read.steps.find((s) => s.ok === false)?.result ?? 'error';
}

/**
 * The trace result worth telling the person about now, or null. A failed
 * last read gives its failure. A read that wasn't attempted gives its gate
 * only when they can act on it and it still holds (a backoff that's over
 * says nothing); otherwise the last attempt's failure, if it failed. With no
 * traces, the stored sign-in and backoff flags decide.
 */
function currentProblem(p: ProviderDiagnostics): string | null {
  const last = p.lastRead;
  if (last) {
    const outcome = outcomeOf(last);
    if (outcome === 'ok') return null;
    if (outcome === 'failed') return failedResult(last);
    const gate = last.steps.find((s) => isGateResult(s.result))?.result;
    if (gate && actionableGate(gate, p)) return gate;
    const attempt = p.lastAttempt;
    if (attempt && outcomeOf(attempt) === 'failed') return failedResult(attempt);
    return null;
  }
  if (p.signedOut) return 'signed-out';
  if (p.backoffActive) return 'backoff';
  return null;
}

/** Gates the person can do something about, and only while they still hold. */
function actionableGate(gate: string, p: ProviderDiagnostics): boolean {
  switch (gate) {
    case 'no-tab':
    case 'tab-not-ready':
    case 'no-credentials':
      return true;
    case 'no-access':
      return p.siteAccess !== 'granted';
    case 'backoff':
      return p.backoffActive;
    default:
      // No consent: Settings itself asks for it, so there's nothing to add here.
      return false;
  }
}

type ProblemKind =
  | 'signed-out'
  | 'no-tab'
  | 'needs-reload'
  | 'no-access'
  | 'rate-limited'
  | 'unreachable'
  | 'changed'
  | 'key-rejected';

/** Trace results (read-trace-core.ts) grouped by what the user can do about them. */
const PROBLEM_BY_RESULT: Record<string, ProblemKind> = {
  'signed-out': 'signed-out',
  'no-credentials': 'signed-out',
  'http-401': 'signed-out',
  'http-403': 'signed-out',
  'no-tab': 'no-tab',
  'tab-not-ready': 'no-tab',
  'needs-reload': 'needs-reload',
  'no-access': 'no-access',
  backoff: 'rate-limited',
  'http-429': 'rate-limited',
  'network-error': 'unreachable',
  timeout: 'unreachable',
  'no-answer': 'unreachable',
  'bad-shape': 'changed',
  'key-rejected': 'key-rejected',
};

/**
 * Plain words for why the last read didn't work, with the fix when there is
 * one. Anything not in the table gets the generic line.
 */
export function readProblemText(result: string, id: ProviderId): string {
  const name = PROVIDER_META[id].displayName;
  const site = siteFor(id)?.site ?? name;
  switch (PROBLEM_BY_RESULT[result]) {
    case 'signed-out':
      return `Not signed in: open ${site} and sign in`;
    case 'no-tab':
      return `Open ${site} in a tab so Tokenomics can read it`;
    case 'needs-reload':
      return `Reload the ${site} tab so Tokenomics can read it`;
    case 'no-access':
      return `Allow access to ${site}`;
    case 'rate-limited':
      return 'Waiting after a rate limit';
    case 'unreachable':
      return `Couldn’t reach ${site}`;
    case 'changed':
      return `${name} changed something; an update may be needed`;
    case 'key-rejected':
      return 'The API key was rejected';
    default:
      return 'Last check didn’t work';
  }
}

// ── Providers with a page of their own ───────────────────────────

/**
 * Every provider has a page (its AI Connections row's arrow): status, what it
 * needs, show/hide, and anything to set (an API key, ChatGPT's plan).
 */
export function hasProviderPage(id: ProviderId): boolean {
  return isProviderId(id);
}

/**
 * "N connected" on the AI Connections row, like the Mac's count of connected
 * providers: those with a usable reading right now. That is a stored reading
 * (read here, or by the Mac app and synced) that isn't from a session since
 * signed out. Shown or hidden doesn't matter, as on the Mac.
 */
export function connectedCount(providers: readonly Pick<ProviderDiagnostics, 'hasReading' | 'signedOut'>[]): number {
  return providers.filter((p) => p.hasReading && !p.signedOut).length;
}

/** Safari site access for a list row: allowed (or not needed), not yet allowed, or refused. */
export type RowAccess = 'ok' | 'missing' | 'blocked';

/**
 * The status under a provider's name in AI Connections. Safari site access
 * comes first, since nothing can be read until it's settled (and alone, so it
 * fits beside the row's Allow button); otherwise the usual status line.
 */
export function rowStatusLine(p: ProviderDiagnostics, access: RowAccess): string {
  if (access === 'ok') return providerStatusLine(p);
  // Kept short: the row's Allow button sits beside it, even in a narrow window.
  const site = siteFor(p.id)?.site ?? PROVIDER_META[p.id].displayName;
  return access === 'missing'
    ? readProblemText('no-access', p.id)
    : `Blocked in Safari: allow ${site} in Safari › Settings › Websites`;
}

// ── Routes ───────────────────────────────────────────────────────

/** Every page of Settings. */
export type SettingsRoute =
  | { kind: 'home' }
  | { kind: 'connections' }
  /** `from`: opened from that company's page, so Back returns there. */
  | { kind: 'provider'; id: ProviderId; from?: CompanyKey }
  | { kind: 'company'; key: CompanyKey }
  | { kind: 'textSize' }
  | { kind: 'color' }
  | { kind: 'about' }
  | { kind: 'report' };

/** The page Back goes to: a provider's page sits under AI Connections, the rest under Settings. */
export function parentRoute(route: SettingsRoute): SettingsRoute | null {
  switch (route.kind) {
    case 'home':
      return null;
    case 'provider':
      return route.from ? { kind: 'company', key: route.from } : { kind: 'connections' };
    case 'company':
      return { kind: 'connections' };
    default:
      return { kind: 'home' };
  }
}

/** `data-nav` key of the row that opens `route`, for putting focus back on it. */
export function navKeyFor(route: SettingsRoute): string | null {
  switch (route.kind) {
    case 'home':
      return null;
    case 'provider':
      return `provider:${route.id}`;
    case 'company':
      return `company:${route.key}`;
    default:
      return route.kind;
  }
}

/**
 * Each page has an address, so the browser's Back (and swipe, ⌘[) steps
 * back inside Settings and a link can open a page directly.
 */
export function hashForRoute(route: SettingsRoute): string {
  switch (route.kind) {
    case 'home':
      return '';
    case 'connections':
      return '#connections';
    case 'provider':
      return route.from ? `#company/${route.from}/${route.id}` : `#provider/${route.id}`;
    case 'company':
      return `#company/${route.key}`;
    case 'textSize':
      return '#text-size';
    case 'color':
      return '#color';
    case 'about':
      return '#about';
    case 'report':
      return '#report';
  }
}

/**
 * The route for a location hash. A provider without a page of its own lands
 * on AI Connections; anything unknown is the top level.
 */
export function routeFromHash(hash: string): SettingsRoute {
  const value = hash.replace(/^#/, '');
  const provider = /^provider\/(.+)$/.exec(value);
  if (provider) {
    const id = provider[1];
    if (!isProviderId(id)) return { kind: 'home' };
    return hasProviderPage(id) ? { kind: 'provider', id } : { kind: 'connections' };
  }
  const pool = /^company\/([^/]+)\/(.+)$/.exec(value);
  if (pool) {
    const [, key, id] = pool;
    if (!isCompanyKey(key)) return { kind: 'connections' };
    return isProviderId(id) && hasProviderPage(id) ? { kind: 'provider', id, from: key } : { kind: 'company', key };
  }
  const company = /^company\/(.+)$/.exec(value);
  if (company) return isCompanyKey(company[1]) ? { kind: 'company', key: company[1] } : { kind: 'connections' };
  if (value === 'connections') return { kind: 'connections' };
  if (value === 'text-size') return { kind: 'textSize' };
  if (value === 'color') return { kind: 'color' };
  if (value === 'about') return { kind: 'about' };
  if (value === 'report') return { kind: 'report' };
  return { kind: 'home' };
}

// ── Keyboard ─────────────────────────────────────────────────────

/** The slice of an element `escapeGoesBack` looks at. */
export interface EscapeTarget {
  tagName?: string;
  type?: string;
  value?: string;
  readOnly?: boolean;
  isContentEditable?: boolean;
}

const TEXT_INPUT_TYPES = new Set(['text', 'password', 'search', 'email', 'url', 'tel', 'number', '']);

/**
 * Escape goes back from a detail, unless it would throw away typing: a text
 * field or editable area that has text in it. Radios, switches, buttons and
 * read-only fields (the report) never hold it up.
 */
export function escapeGoesBack(target: EscapeTarget | null): boolean {
  if (!target) return true;
  if (target.isContentEditable) return false;
  const tag = (target.tagName ?? '').toUpperCase();
  const typing =
    (tag === 'TEXTAREA' || (tag === 'INPUT' && TEXT_INPUT_TYPES.has((target.type ?? '').toLowerCase()))) &&
    !target.readOnly;
  return !(typing && (target.value ?? '') !== '');
}

/** Screen-reader line after a keyboard reorder: "Claude, position 3 of 14". */
export function reorderAnnouncement(name: string, order: readonly ProviderId[], id: ProviderId): string {
  return `${name}, position ${order.indexOf(id) + 1} of ${order.length}`;
}

// ── Pointer (provider list drag) ─────────────────────────────────

/** A press on a provider row that hasn't become a drag yet. */
export interface RowPress {
  pointerId: number;
  y: number;
}

export interface PointerSample {
  pointerId: number;
  /** MouseEvent.buttons: bit 1 is the primary button. */
  buttons: number;
  clientY: number;
}

/**
 * What a pointer move means for a pending press: still a click ('wait'), a
 * drag ('start'), or over ('cancel', the button came up somewhere we didn't
 * see). Another pointer's moves don't count.
 */
export function pressStep(press: RowPress, e: PointerSample, thresholdPx = 4): 'wait' | 'start' | 'cancel' {
  if (e.pointerId !== press.pointerId) return 'wait';
  if ((e.buttons & 1) === 0) return 'cancel';
  return Math.abs(e.clientY - press.y) >= thresholdPx ? 'start' : 'wait';
}

// ── Visibility ───────────────────────────────────────────────────

/** The page's visibility saves, one after another (see applyVisibilityToggleFresh). */
let visibilitySaves: Promise<unknown> = Promise.resolve();

/**
 * A show/hide toggle saved over what storage holds now, not over what the
 * page loaded: a page that hasn't finished loading (or is stale because the
 * Mac synced meanwhile) must not wipe the other providers' settings. Saves
 * are chained, so two quick toggles can't both load the same map and have
 * the second save write the first away: each load waits for the save
 * before it. (A Mac sync lands through the background; the gap left is the
 * moment between one load and its save.)
 */
export function applyVisibilityToggleFresh(
  providerId: ProviderId,
  enabled: boolean,
  loadStored: () => Promise<Record<string, ProviderVisibilitySetting>>,
  setStorage: StorageSetter,
  sendBridge: BridgeSender = scheduleBridgeSend,
): Promise<Record<string, ProviderVisibilitySetting>> {
  const save = async () => applyVisibilityToggle(providerId, enabled, await loadStored(), setStorage, sendBridge);
  const run = visibilitySaves.then(save, save);
  visibilitySaves = run.catch(() => undefined);
  return run;
}
