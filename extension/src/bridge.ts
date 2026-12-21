/**
 * Native Messaging Host bridge — sends batched provider snapshots and settings
 * to the TokenomicsBridge Mac helper, and merges its response back into local
 * chrome.storage.local.
 *
 * Storage keys owned by this module:
 *   bridgeState              — BridgeState object (lastSuccessAt, schema/app version, status ring)
 *   bridgeStatus             — BridgeStatusEntry[] ring buffer, cap 50 (convenience alias for
 *                              bridgeState.status; kept flat so the options page can read it cheaply)
 *   nativeSnapshots          — Record<string, BridgeSnapshot> — Mac-side provider snapshots,
 *                              keyed by provider id; replaced by each ok reply's complete set.
 *   pendingRequestedActions  — Partial<{ refreshNativeProviders: boolean }> — written by the popup
 *                              or options page when the user requests a native refresh; cleared here
 *                              after being included in the next outbound envelope.
 *   providerVisibility       — Record<string, ProviderVisibilitySetting> — per-provider enabled
 *                              flag + lastChangedAt; merged with the Mac side on every round trip.
 *   providerOrder            — ProviderOrderSetting — tab order + lastChangedAt; newest wins, the
 *                              Mac's is adopted via adoptIncomingOrder (keeps its timestamp so the
 *                              echo is a no-op).
 */

import {
  BRIDGE_HOST_NAME,
  BRIDGE_SCHEMA_VERSION,
  type BridgeRequest,
  type BridgeResponse,
  type BridgeSnapshot,
  type BridgeWindow,
  type ProviderOrderSetting,
  type ProviderVisibilitySetting,
} from './bridge-types';
import { CONSENT_KEY, isConsentGranted } from './consent-state';
import { adoptIncomingOrder } from './provider-order';
import { toWireDate } from './wire-date';
import type { ProviderUsageSnapshot, WindowUsage } from './snapshot';
import { startTrace, type TraceRecorder, type TraceTrigger } from './read-trace-core';

// Storage keys for provider snapshots — must stay in sync with storage.ts KEYS.
// Every web reader's storage key. Keep in sync with storage.ts KEYS. The bridge
// gather iterates ALL of these so a new reader is transmitted automatically — the
// old hard-coded 3-key list silently dropped geminiConsumer/grok/perplexity/
// leonardo (computed + badged but never sent to the Mac).
//
// elevenlabs IS sent (from either the user's web sign-in or an API key pasted into
// the extension — both are just numbers; the key itself never crosses). The Mac
// decides which source wins: its own API-key reader always takes precedence, and
// the bridge reading is only used when no Mac key is configured. See
// ElevenLabsProvider.swift (ElevenLabsSourceResolver).
const SNAPSHOT_KEYS = {
  claude: 'claudeSnapshot',
  chatgpt: 'chatgptSnapshot',
  geminiConsumer: 'geminiConsumerSnapshot',
  midjourney: 'midjourneySnapshot',
  grok: 'grokSnapshot',
  perplexity: 'perplexitySnapshot',
  leonardo: 'leonardoSnapshot',
  elevenlabs: 'elevenLabsSnapshot',
  suno: 'sunoSnapshot',
  udio: 'udioSnapshot',
} as const;

// ── Command handler registry ─────────────────────────────────────
// background.ts registers handlers on boot to avoid a circular import.

let refreshWebProvidersHandler: (() => void) | null = null;

/**
 * Register the handler that will be called when the Mac app sends a
 * "refreshWebProviders" command. background.ts calls this on SW boot so
 * bridge.ts never needs to import background.ts directly.
 */
export function registerRefreshWebProvidersHandler(handler: () => void): void {
  refreshWebProvidersHandler = handler;
}

// ── Public types ─────────────────────────────────────────────────

export interface BridgeStatusEntry {
  ts: number;
  level: 'ok' | 'warn' | 'error';
  message: string;
}

export interface BridgeState {
  lastSuccessAt: number | null;
  lastBridgeSchemaVersion: number | null;
  lastMacAppVersion: string | null;
  /** Ring buffer, capped at BRIDGE_STATUS_CAP entries. */
  status: BridgeStatusEntry[];
  /**
   * The Mac host answered but refused the exchange (`ok:false`): reachable but not
   * syncing, which the popup must not show as "connected". Cleared on success.
   * Optional: states stored by older builds don't have it.
   */
  lastHostError?: { at: number; message: string } | null;
  /**
   * From the last ok reply: false = the host answered but the menu-bar app isn't
   * running, so native readings aren't live. null/absent = the host didn't say.
   */
  macAppRunning?: boolean | null;
  /** From the last ok reply: false = no menu-bar app on this Mac. null/absent = not said. */
  macAppPresent?: boolean | null;
}

export type BridgeSendReason = 'snapshot' | 'heartbeat' | 'settings' | 'ping';

/** What a send's read trace says started it, unless the caller says more (popup open, Refresh). */
const REASON_TRIGGER: Record<BridgeSendReason, TraceTrigger> = {
  snapshot: 'reading',
  heartbeat: 'alarm',
  settings: 'settings',
  ping: 'startup',
};

// ── Internal state ───────────────────────────────────────────────

const BRIDGE_STATUS_CAP = 50;

/** In-flight promise for the current sendNativeMessage call. */
let inFlightPromise: Promise<BridgeResponse | null> | null = null;
/** One follow-up send for callers that arrived while a send was in flight. */
let followUpPromise: Promise<BridgeResponse | null> | null = null;
let followUpReason: BridgeSendReason = 'snapshot';
let followUpWhy: TraceTrigger | undefined;

/** Debounce timer handle for scheduleBridgeSend. */
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let pendingReason: BridgeSendReason = 'snapshot';

/**
 * "Stop reading and delete my data" is under way: from this moment the bridge
 * acts as if consent were gone, even though storage still holds it until the
 * popup clears it (after the revoke notice is out).
 */
let revokeInProgress = false;
/**
 * The consent record that was revoked (its `grantedAt`). Until storage is cleared
 * it still reads as granted, so it's matched here; a later grant has a new
 * `grantedAt` and counts again. Reset once consent is seen gone.
 */
let revokedGrant: { grantedAt: unknown } | null = null;

// ── Storage helpers (callback → promise) ─────────────────────────

function storageGet(keys: string[]): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (items) => resolve(items));
  });
}

function storageSet(items: Record<string, unknown>): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set(items, () => resolve());
  });
}

// ── Wire translation ─────────────────────────────────────────────

/**
 * Converts a WindowUsage (utilization 0-100) to a BridgeWindow (utilization 0-1),
 * or null when it holds a value the Mac can't decode. The Mac's window fields are
 * required (resetsAt a Date, the numbers Doubles), and NaN/Infinity serialise as
 * JSON null, so one bad window would otherwise make it reject the WHOLE batch.
 */
function toBridgeWindow(w: WindowUsage): BridgeWindow | null {
  const resetsAt = toWireDate(w.resetsAt);
  if (resetsAt === null) return null;
  if (typeof w.label !== 'string') return null;
  if (!Number.isFinite(w.utilization) || !Number.isFinite(w.windowDurationSec)) return null;
  return {
    label: w.label,
    utilization: w.utilization / 100,
    resetsAt,
    windowDurationSec: w.windowDurationSec,
    ...(typeof w.sublabelOverride === 'string' ? { sublabelOverride: w.sublabelOverride } : {}),
    ...(w.showsResetWithOverride ? { showsResetWithOverride: true } : {}),
  };
}

function isFiniteOrNull(n: unknown): n is number | null {
  return n === null || (typeof n === 'number' && Number.isFinite(n));
}

/**
 * Swift's `Date.distantFuture` on the wire. The Mac app (2.10.5 too) treats
 * that date as "no reset": no countdown, no pace dot, never "reset passed",
 * and with a sublabel override it shows the override instead of a date.
 * It's the same window the Mac builds itself for an idle Claude or Codex
 * session (resetsAt .distantFuture, "No active session").
 */
export const NO_RESET_WIRE_DATE = '4001-01-01T00:00:00Z';
export const IDLE_SESSION_TEXT = 'No active session';

/**
 * The Gemini app's 5-hour window while idle has no reset time (Google omits
 * it until the next prompt). The Mac needs a date there, and without one the
 * whole Gemini reading used to be left out of the sync, so the Mac kept
 * showing the last 5-hour number. Sent as the Mac's own idle window instead:
 * 0% as read, "No active session", no countdown or pace dot. The stored
 * snapshot (and the popup) keep the empty reset.
 */
function idleForMac(snap: ProviderUsageSnapshot): ProviderUsageSnapshot['shortWindow'] {
  const w = snap.shortWindow;
  if (snap.provider !== 'geminiConsumer' || (w.resetsAt ?? '') !== '') return w;
  return { ...w, resetsAt: NO_RESET_WIRE_DATE, sublabelOverride: IDLE_SESSION_TEXT };
}

/**
 * Converts a ProviderUsageSnapshot (capturedAt as ms epoch, utilization 0-100)
 * to a BridgeSnapshot (whole-second ISO dates, utilization 0-1).
 *
 * Sends what's valid: a bad long window becomes null, bad extra bars and credits
 * are left out, and a snapshot whose main window (or capture time) is unusable is
 * left out entirely. Exported for tests.
 */
export function toBridgeSnapshotSafe(snap: ProviderUsageSnapshot): BridgeSnapshot | null {
  const shortWindow = toBridgeWindow(idleForMac(snap));
  const capturedAt = toWireDate(snap.capturedAt);
  if (shortWindow === null || capturedAt === null) return null;
  const wire: BridgeSnapshot = {
    provider: snap.provider,
    capturedAt,
    ...(typeof snap.estimated === 'boolean' ? { estimated: snap.estimated } : {}),
    shortWindow,
    longWindow: snap.longWindow ? toBridgeWindow(snap.longWindow) : null,
    planLabel: typeof snap.planLabel === 'string' ? snap.planLabel : '',
  };
  const extraWindows = (snap.extras?.scopedWeekly ?? [])
    .map(toBridgeWindow)
    .filter((w): w is BridgeWindow => w !== null);
  if (extraWindows.length > 0) wire.extraWindows = extraWindows;
  const c = snap.extras?.usageCredits;
  if (c && typeof c.used === 'number' && Number.isFinite(c.used) && isFiniteOrNull(c.limit) && typeof c.currency === 'string') {
    wire.credits = { used: c.used, limit: c.limit, currency: c.currency };
  }
  return wire;
}

/** Visibility stamps in whole seconds; an entry with no usable stamp stays local. */
function toWireVisibility(
  map: Record<string, ProviderVisibilitySetting>,
): Record<string, ProviderVisibilitySetting> {
  const out: Record<string, ProviderVisibilitySetting> = {};
  for (const [id, setting] of Object.entries(map)) {
    const lastChangedAt = toWireDate(setting?.lastChangedAt);
    if (lastChangedAt === null || typeof setting.enabled !== 'boolean') continue;
    out[id] = { enabled: setting.enabled, lastChangedAt };
  }
  return out;
}

function toWireOrder(order: ProviderOrderSetting | undefined): ProviderOrderSetting | undefined {
  if (!order || !Array.isArray(order.order)) return undefined;
  const lastChangedAt = toWireDate(order.lastChangedAt);
  return lastChangedAt === null ? undefined : { order: order.order, lastChangedAt };
}

// ── Bridge status helpers ────────────────────────────────────────

function appendStatus(
  existing: BridgeStatusEntry[],
  level: BridgeStatusEntry['level'],
  message: string,
): BridgeStatusEntry[] {
  const entry: BridgeStatusEntry = { ts: Date.now(), level, message };
  const next = [...existing, entry];
  return next.length > BRIDGE_STATUS_CAP ? next.slice(next.length - BRIDGE_STATUS_CAP) : next;
}

async function loadBridgeState(): Promise<BridgeState> {
  const result = await storageGet(['bridgeState']);
  const raw = result['bridgeState'];
  if (raw && typeof raw === 'object') return raw as BridgeState;
  return { lastSuccessAt: null, lastBridgeSchemaVersion: null, lastMacAppVersion: null, status: [] };
}

async function saveBridgeState(state: BridgeState): Promise<void> {
  await storageSetWithConsent({ bridgeState: state, bridgeStatus: state.status });
}

/**
 * Writes only while consent stands. Every write in `doSend` follows an await, and
 * a revoke (and the storage clear after it) can land during any of them, so each
 * one re-checks rather than trusting a check made earlier in the exchange.
 */
async function storageSetWithConsent(items: Record<string, unknown>): Promise<boolean> {
  if (!(await hasStoredConsent())) return false;
  await storageSet(items);
  return true;
}

// ── Merge helpers ────────────────────────────────────────────────

/** Instant of an ISO stamp; unparseable counts as oldest. */
function stampMs(iso: string | undefined): number {
  const ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isNaN(ms) ? -Infinity : ms;
}

/**
 * Merges two providerVisibility maps. Per provider, the entry with the later
 * lastChangedAt wins; on a tie the local one stays. Stamps are compared as
 * instants, not strings: "…05Z" sorts after "…05.900Z" as text.
 */
function mergeVisibility(
  local: Record<string, ProviderVisibilitySetting>,
  incoming: Record<string, ProviderVisibilitySetting>,
): Record<string, ProviderVisibilitySetting> {
  const merged: Record<string, ProviderVisibilitySetting> = { ...local };
  for (const [id, incomingSetting] of Object.entries(incoming)) {
    const localSetting = merged[id];
    if (!localSetting || stampMs(incomingSetting.lastChangedAt) > stampMs(localSetting.lastChangedAt)) {
      merged[id] = incomingSetting;
    }
  }
  return merged;
}

/**
 * The Mac's reply is the complete set of native snapshots: a provider missing
 * from it was disconnected on the Mac (or the Mac app isn't running), so it is
 * dropped rather than kept forever. Within one reply the later capturedAt wins.
 * Returns null when the reply has no nativeSnapshots field at all, which says
 * nothing about the Mac's providers, so the stored map is kept.
 */
function nativeSnapshotsFromReply(incoming: unknown): Record<string, BridgeSnapshot> | null {
  if (!Array.isArray(incoming)) return null;
  const merged: Record<string, BridgeSnapshot> = {};
  for (const snap of incoming as BridgeSnapshot[]) {
    if (!snap || typeof snap.provider !== 'string') continue;
    const current = merged[snap.provider];
    if (!current || stampMs(snap.capturedAt) > stampMs(current.capturedAt)) {
      merged[snap.provider] = snap;
    }
  }
  return merged;
}

// ── Core send ────────────────────────────────────────────────────

function isOkResponse(raw: unknown): raw is BridgeResponse {
  return typeof raw === 'object' && raw !== null && (raw as { ok?: unknown }).ok === true;
}

/**
 * Never claim a newer schema than the Mac last said it speaks: the host rejects a
 * request whose schemaVersion is above its own outright, and extensions update
 * long before Mac apps do. This only works while new request fields stay
 * optional, so a version bump must be additive (older hosts ignore unknown keys).
 */
function requestSchemaVersion(state: BridgeState): number {
  const mac = state.lastBridgeSchemaVersion;
  return typeof mac === 'number' && mac >= 1 ? Math.min(BRIDGE_SCHEMA_VERSION, mac) : BRIDGE_SCHEMA_VERSION;
}

async function hasStoredConsent(): Promise<boolean> {
  const raw = (await storageGet([CONSENT_KEY]))[CONSENT_KEY];
  if (!isConsentGranted(raw)) {
    // The revoked record is gone (storage cleared), so any consent from now on is new.
    revokedGrant = null;
    return false;
  }
  if (revokeInProgress) return false;
  return revokedGrant === null || (raw as { grantedAt?: unknown }).grantedAt !== revokedGrant.grantedAt;
}

/**
 * Sends one request. `lastError` is only readable inside the callback, so its
 * message is captured there for the caller's status entry.
 */
function sendNative(request: BridgeRequest): Promise<{ response: unknown; error: string | null }> {
  return new Promise((resolve) => {
    chrome.runtime.sendNativeMessage(BRIDGE_HOST_NAME, request, (raw: unknown) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        resolve({ response: null, error: lastError.message ?? 'unknown error' });
        return;
      }
      resolve({ response: raw, error: null });
    });
  });
}

/**
 * Before consent (or after "Stop reading and delete my data") the bridge only
 * says the extension exists: no snapshots, no settings, and nothing from the
 * reply is stored — the Mac's native readings are user data too. With
 * `clearWebSnapshots` it also asks the Mac to drop what this browser bridged.
 */
async function sendWithoutConsent(clearWebSnapshots = false, t?: TraceRecorder): Promise<BridgeResponse | null> {
  const request: BridgeRequest = {
    schemaVersion: BRIDGE_SCHEMA_VERSION,
    envelopeSentAt: toWireDate(Date.now()) ?? '',
    extensionId: chrome.runtime.id,
    snapshots: [],
    ...(clearWebSnapshots ? { clearWebSnapshots: true } : {}),
  };
  const started = Date.now();
  const { response, error } = await sendNative(request);
  if (t) traceHost(t, error, started);
  const ok = isOkResponse(response);
  if (t && error === null) t.step('reply', ok ? 'ok' : 'sync-failed', ok ? undefined : 'host-error');
  return ok ? response : null;
}

/** The native host step: how sendNativeMessage itself went (never its message text). */
function traceHost(t: TraceRecorder, nativeError: string | null, started: number): void {
  const ms = Date.now() - started;
  if (nativeError === null) t.step('host', 'ok', undefined, ms);
  else t.step('host', 'sync-failed', nativeError.includes('host not found') ? 'no-host' : 'native-error', ms);
}

/** One exchange with the Mac, traced as the `mac-sync` read. */
async function doSend(reason: BridgeSendReason, why?: TraceTrigger): Promise<BridgeResponse | null> {
  const t = startTrace('mac-sync', why ?? REASON_TRIGGER[reason]);
  try {
    return await exchange(t);
  } catch (err) {
    // After the reply only storage writes remain; before the send, storage reads.
    if (t.last()?.step === 'reply') t.step('store', 'store-failed');
    else t.step('snapshots', 'error');
    throw err;
  } finally {
    t.end();
  }
}

async function exchange(t: TraceRecorder): Promise<BridgeResponse | null> {
  if (!(await hasStoredConsent())) {
    t.step('consent', 'no-consent');
    return sendWithoutConsent(false, t);
  }
  t.step('consent', 'ok');

  // 1. Gather provider snapshots directly from chrome.storage.local (avoids
  //    pulling in webextension-polyfill — storage.ts owns those reads in prod,
  //    but bridge.ts must stay polyfill-free for test compatibility).
  const allSnapshotKeys = Object.values(SNAPSHOT_KEYS);
  const snapshotResult = await storageGet(allSnapshotKeys);

  function parseSnap(raw: unknown): ProviderUsageSnapshot | null {
    if (!raw || typeof raw !== 'object') return null;
    return raw as ProviderUsageSnapshot;
  }

  // Transmit every present web-reader snapshot. Iterating the key set (rather
  // than naming each) means a newly-added reader ships without a code change here.
  const snapshots: BridgeSnapshot[] = [];
  for (const key of allSnapshotKeys) {
    const snap = parseSnap(snapshotResult[key]);
    const wire = snap ? toBridgeSnapshotSafe(snap) : null;
    if (wire) snapshots.push(wire);
  }
  t.step('snapshots', 'ok', snapshots.length);

  // 2. Gather settings and pending actions from storage
  const stored = await storageGet(['providerVisibility', 'providerOrder', 'pendingRequestedActions']);
  const providerOrder = stored['providerOrder'] as ProviderOrderSetting | undefined;
  const providerVisibility = (stored['providerVisibility'] as Record<string, ProviderVisibilitySetting>) ?? {};
  const requestedActions = (stored['pendingRequestedActions'] as Record<string, boolean>) ?? {};

  // Clear pending actions before the send so we don't double-deliver on retry
  await storageSetWithConsent({ pendingRequestedActions: {} });

  // 3. Build the request envelope
  const wireOrder = toWireOrder(providerOrder);
  const priorState = await loadBridgeState();
  const request: BridgeRequest = {
    schemaVersion: requestSchemaVersion(priorState),
    envelopeSentAt: toWireDate(Date.now()) ?? '',
    extensionId: chrome.runtime.id,
    snapshots,
    settings: { providerVisibility: toWireVisibility(providerVisibility), ...(wireOrder ? { providerOrder: wireOrder } : {}) },
    requestedActions: Object.keys(requestedActions).length > 0 ? requestedActions : undefined,
  };

  // 4. Send over NMH (callback → promise)
  const sendStarted = Date.now();
  const { response, error: nativeError } = await sendNative(request);
  traceHost(t, nativeError, sendStarted);

  // Consent may have been withdrawn while the Mac was answering: store nothing.
  if (!(await hasStoredConsent())) {
    t.step('reply', 'no-consent');
    return null;
  }

  // 5. Load current bridge state for mutation
  const state = await loadBridgeState();

  if (nativeError !== null) {
    // Error path — append status entry
    const errMsg = 'sendNativeMessage failed: ' + nativeError;
    state.status = appendStatus(state.status, 'error', errMsg);
    // Only blank lastSuccessAt when the host is entirely absent
    if (nativeError.includes('host not found')) {
      state.lastSuccessAt = null;
    }
    await saveBridgeState(state);
    t.step('store', 'ok');
    return null;
  }

  // The host answers every failure (undecodable request, unsupported schema,
  // oversized message, no bridge folder) with a well-formed `ok:false` frame.
  if (!isOkResponse(response)) {
    const raw = response as Partial<BridgeResponse> | undefined;
    const message = typeof raw?.error === 'string' && raw.error !== '' ? raw.error : 'unknown error';
    state.status = appendStatus(state.status, 'error', `Mac bridge error: ${message}`);
    state.lastHostError = { at: Date.now(), message };
    // The error frame still says which schema the host speaks; the next request uses it.
    if (typeof raw?.bridgeSchemaVersion === 'number') state.lastBridgeSchemaVersion = raw.bridgeSchemaVersion;
    t.step('reply', 'sync-failed', 'host-error');
    await saveBridgeState(state);
    t.step('store', 'ok');
    return null;
  }
  t.step('reply', 'ok');

  // 6. Process successful response
  // Replace nativeSnapshots with the reply's complete set (C4).
  const replyNative = nativeSnapshotsFromReply((response as { nativeSnapshots?: unknown }).nativeSnapshots);
  if (replyNative !== null) await storageSetWithConsent({ nativeSnapshots: replyNative });

  // Merge providerVisibility into what's stored NOW: a toggle saved while this
  // round trip was in flight must not be overwritten by the copy sent with it.
  const responseVisibility = response.settings?.providerVisibility ?? {};
  const latestVisibility =
    ((await storageGet(['providerVisibility']))['providerVisibility'] as
      | Record<string, ProviderVisibilitySetting>
      | undefined) ?? {};
  const mergedVisibility = mergeVisibility(latestVisibility, responseVisibility);
  await storageSetWithConsent({ providerVisibility: mergedVisibility });

  // Adopt the Mac's order if newer. Re-read storage first: the options page may have
  // saved a reorder while this round trip was in flight, and that must not be clobbered.
  const incomingOrder = response.settings?.providerOrder;
  if (incomingOrder) {
    const latest = (await storageGet(['providerOrder']))['providerOrder'] as ProviderOrderSetting | undefined;
    const adopted = adoptIncomingOrder(latest, incomingOrder);
    if (adopted) await storageSetWithConsent({ providerOrder: adopted });
  }

  // Dispatch commands
  for (const cmd of response.commands ?? []) {
    if (cmd.kind === 'refreshWebProviders') {
      // A command stays in the Mac's file until it expires and comes back on every
      // exchange; act on each issue once. Older Mac apps (no issuedAt) never clear
      // it, so for them refresh at most every 10 minutes instead of every exchange.
      const key = cmd.issuedAt ?? '';
      const last = (await storageGet(['lastBridgeRefresh']))['lastBridgeRefresh'] as
        | { key: string; at: number }
        | undefined;
      const due = key !== '' ? last?.key !== key : !last || Date.now() - last.at > 10 * 60_000;
      if (due && refreshWebProvidersHandler) {
        if (await storageSetWithConsent({ lastBridgeRefresh: { key, at: Date.now() } })) {
          refreshWebProvidersHandler();
        }
      }
    } else {
      state.status = appendStatus(state.status, 'warn', `Unknown bridge command: ${cmd.kind}`);
    }
  }

  // Update state on success
  state.lastSuccessAt = Date.now();
  state.lastHostError = null;
  state.lastBridgeSchemaVersion = response.bridgeSchemaVersion ?? null;
  state.lastMacAppVersion = response.macAppVersion ?? null;
  // Only a reply that says so counts; older hosts don't send the field (null = unknown).
  state.macAppRunning = typeof response.macAppRunning === 'boolean' ? response.macAppRunning : null;
  state.macAppPresent = typeof response.macAppPresent === 'boolean' ? response.macAppPresent : null;
  state.status = appendStatus(state.status, 'ok', `Bridge ok — Mac app ${response.macAppVersion}`);
  await saveBridgeState(state);
  t.step('store', 'ok');

  return response;
}

// ── Public API ───────────────────────────────────────────────────

/**
 * "Stop reading and delete my data": ask the Mac to forget the web readings
 * this browser bridged (top-level `clearWebSnapshots: true`). Called while the
 * extension's own data is still in storage, before it is cleared, so the
 * request goes out even if the clear wins any race. Stores nothing.
 *
 * Each native message starts its own host process, and they take the bridge
 * lock in whatever order they reach it. A send already in flight could merge
 * this browser's readings back after the revoke, so the revoke waits for it
 * (and its queued follow-up), and no new send carries readings from here on.
 */
export async function sendRevokeNotice(): Promise<void> {
  revokeInProgress = true;
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  try {
    const consent = (await storageGet([CONSENT_KEY]))[CONSENT_KEY] as { grantedAt?: unknown } | undefined;
    if (isConsentGranted(consent)) revokedGrant = { grantedAt: consent?.grantedAt };
    await Promise.all([inFlightPromise, followUpPromise].map((p) => p?.catch(() => null)));
    await sendWithoutConsent(true);
  } finally {
    revokeInProgress = false;
  }
}

/**
 * Force-flush whatever local state is pending. Single-flight: a call made while a
 * send is in flight can't join it, because that send already read storage and
 * would miss the change the caller is flushing. All such callers share ONE
 * follow-up send that starts when the current one ends.
 */
export function sendBridgeBatch(reason: BridgeSendReason, why?: TraceTrigger): Promise<BridgeResponse | null> {
  if (inFlightPromise === null) {
    inFlightPromise = doSend(reason, why).finally(() => {
      inFlightPromise = null;
    });
    return inFlightPromise;
  }
  followUpReason = reason;
  followUpWhy = why;
  if (followUpPromise === null) {
    followUpPromise = inFlightPromise
      .catch(() => null)
      .then(() => {
        followUpPromise = null;
        return sendBridgeBatch(followUpReason, followUpWhy);
      });
  }
  return followUpPromise;
}

/**
 * Schedule a debounced send (500ms). Multiple calls within the window coalesce
 * into one sendBridgeBatch at the end of the window. Called after each
 * provider snapshot write.
 */
export function scheduleBridgeSend(reason: BridgeSendReason): void {
  // Keep the highest-priority reason if called multiple times before flush
  pendingReason = reason;
  if (debounceTimer !== null) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void sendBridgeBatch(pendingReason);
  }, 500);
}
