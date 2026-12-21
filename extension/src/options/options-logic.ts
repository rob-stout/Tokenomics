/**
 * Pure business logic for the options page — no DOM, no browser APIs.
 * Extracted so unit tests can import without pulling in webextension-polyfill.
 */

import type { ProviderOrderSetting, ProviderVisibilitySetting } from '../bridge-types';
import { stampUserOrder } from '../provider-order';
import { scheduleBridgeSend, type BridgeSendReason } from '../bridge';
import { isProviderId, PROVIDER_META, type ProviderId } from '../types';
import { siteFor } from '../popup/popup-logic';
import { toWireDate } from '../wire-date';
import type { ProviderDiagnostics } from '../diagnostics-report';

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
  const parts: string[] = [];
  if (p.readingAge) {
    parts.push(p.readBy === 'mac-app' ? `Last read ${p.readingAge} by the Mac app` : `Last read ${p.readingAge}`);
  } else {
    parts.push(p.readBy === 'mac-app' ? 'Read by the Mac app, no reading yet' : 'Not read yet');
  }
  const failed = p.lastRead && !p.lastRead.ok ? p.lastRead.steps.find((s) => s.ok === false) : undefined;
  const problem = failed
    ? readProblemText(failed.result, p.id)
    : p.signedOut
      ? readProblemText('signed-out', p.id)
      : p.backoffActive
        ? readProblemText('backoff', p.id)
        : null;
  if (problem) parts.push(problem);
  return parts.join(' · ');
}

type ProblemKind = 'signed-out' | 'no-tab' | 'no-access' | 'rate-limited' | 'unreachable' | 'changed' | 'key-rejected';

/** Trace results (read-trace-core.ts) grouped by what the user can do about them. */
const PROBLEM_BY_RESULT: Record<string, ProblemKind> = {
  'signed-out': 'signed-out',
  'no-credentials': 'signed-out',
  'http-401': 'signed-out',
  'http-403': 'signed-out',
  'no-tab': 'no-tab',
  'tab-not-ready': 'no-tab',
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

/** The view a settings route returns focus to: the row that opened it. */
export type SettingsRoute =
  | { kind: 'home' }
  | { kind: 'provider'; id: ProviderId }
  | { kind: 'textSize' }
  | { kind: 'about' }
  | { kind: 'report' };

/** `data-nav` key of the row that opens `route`, for putting focus back on it. */
export function navKeyFor(route: SettingsRoute): string | null {
  switch (route.kind) {
    case 'home':
      return null;
    case 'provider':
      return `provider:${route.id}`;
    default:
      return route.kind;
  }
}

// ── Routes (hash) ────────────────────────────────────────────────

/**
 * Each detail has an address, so the browser's Back (and swipe, ⌘[) steps
 * back inside Settings and a link can open a page directly.
 */
export function hashForRoute(route: SettingsRoute): string {
  switch (route.kind) {
    case 'home':
      return '';
    case 'provider':
      return `#provider/${route.id}`;
    case 'textSize':
      return '#text-size';
    case 'about':
      return '#about';
    case 'report':
      return '#report';
  }
}

/** The route for a location hash; anything unknown is the top level. */
export function routeFromHash(hash: string): SettingsRoute {
  const value = hash.replace(/^#/, '');
  const provider = /^provider\/(.+)$/.exec(value);
  if (provider) return isProviderId(provider[1]) ? { kind: 'provider', id: provider[1] } : { kind: 'home' };
  if (value === 'text-size') return { kind: 'textSize' };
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

/**
 * A show/hide toggle saved over what storage holds now, not over what the
 * page loaded: a page that hasn't finished loading (or is stale because the
 * Mac synced meanwhile) must not wipe the other providers' settings.
 */
export async function applyVisibilityToggleFresh(
  providerId: ProviderId,
  enabled: boolean,
  loadStored: () => Promise<Record<string, ProviderVisibilitySetting>>,
  setStorage: StorageSetter,
  sendBridge: BridgeSender = scheduleBridgeSend,
): Promise<Record<string, ProviderVisibilitySetting>> {
  return applyVisibilityToggle(providerId, enabled, await loadStored(), setStorage, sendBridge);
}
