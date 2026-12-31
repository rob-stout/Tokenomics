/**
 * Pure popup logic — no DOM, no chrome APIs, fully unit-testable.
 *
 * Responsible for merging web-fetched snapshots and Mac-bridge native
 * snapshots into a single ordered list, filtered by per-provider visibility.
 */

import type { BridgeState } from '../bridge';
import type { ExtensionResponse } from '../messages';
import type { BridgeSnapshot, ProviderVisibilitySetting } from '../bridge-types';
import type { ProviderUsageSnapshot } from '../snapshot';
import { sortByOrder } from '../provider-order';
import { PROVIDERS, type ProviderId } from '../types';

// Web-fetchable providers — rendered from extension-local snapshots.
// Order here drives the display order for web providers.
// geminiConsumer is content-script-driven (not a SW poll), but its snapshot
// is stored locally and bridged the same way as claude/midjourney — it belongs
// in WEB_PROVIDERS so the popup shows it with an empty state when no data yet.
// leonardo is also content-script-driven (Cognito token grab) — same pattern.
// suno is content-script-driven too (in-page billing fetch with the Clerk cookie).
// udio is a plain SW poll (cookie auth), like grok / perplexity.
export const WEB_PROVIDERS: readonly ProviderId[] = [
  'claude',
  'chatgpt',
  'midjourney',
  'geminiConsumer',
  'elevenlabs',
  'grok',
  'perplexity',
  'leonardo',
  'suno',
  'udio',
];

// Native-only providers — rendered from Mac-bridge snapshots only.
// Order here drives the display order for native providers (appended after web).
/**
 * Company groups, as the Mac app's "Group by Company" shows them: the web tab
 * (`tab`) also shows the company's Mac-only pool (`member`) under its own header.
 */
export const COMPANY_GROUPS: ReadonlyArray<{
  tab: ProviderId;
  tabTitle: string;
  member: ProviderId;
  memberTitle: string;
}> = [
  { tab: 'chatgpt', tabTitle: 'ChatGPT', member: 'codex', memberTitle: 'Codex CLI' },
  { tab: 'geminiConsumer', tabTitle: 'Gemini (app)', member: 'gemini', memberTitle: 'Gemini CLI' },
  { tab: 'grok', tabTitle: 'Grok', member: 'grokBot', memberTitle: 'Grok Bot' },
];

/**
 * A company member pool with nothing current to say: every window's reset is the
 * Mac's "no date" placeholder (e.g. Codex CLI with no recent session). The web tab
 * already shows that allowance live, so the empty duplicate is left out.
 */
export function memberHasNothingCurrent(snap: BridgeSnapshot | null | undefined): boolean {
  if (!snap) return true;
  const windows = [snap.shortWindow, ...(snap.longWindow ? [snap.longWindow] : [])];
  const farFuture = Date.UTC(3000, 0, 1);
  return windows.every((w) => Date.parse(w.resetsAt) > farFuture);
}

// 'codex' is the Codex CLI (Mac-only). It must NOT share a key with the ChatGPT web
// reading: they are separate usage meters, and keying both as 'codex' let the newer one
// replace the other in the OpenAI tab.
export const NATIVE_ONLY_PROVIDERS: readonly ProviderId[] = ['codex', 'copilot', 'cursor', 'gemini', 'grokBot'];

// Web providers whose usage the extension reads from the logged-in browser
// session. Their empty state tells the user to sign in to that site (NOT to
// install the Mac app). URLs are the hosts the readers run on (manifest
// content_scripts). Kept here next to WEB_PROVIDERS so the two stay in sync —
// the `signInCoversAllWebProviders` test enforces that every web provider is
// covered by SIGN_IN or COUNT_LOCALLY, so a new reader can't fall through to
// the wrong "install the menu bar app" fallback again.
export const SIGN_IN: Partial<Record<ProviderId, { url: string; site: string }>> = {
  claude: { url: 'https://claude.ai', site: 'claude.ai' },
  midjourney: { url: 'https://www.midjourney.com/', site: 'midjourney.com' },
  grok: { url: 'https://grok.com', site: 'grok.com' },
  perplexity: { url: 'https://www.perplexity.ai', site: 'perplexity.ai' },
  leonardo: { url: 'https://app.leonardo.ai', site: 'leonardo.ai' },
  suno: { url: 'https://suno.com', site: 'suno.com' },
  udio: { url: 'https://www.udio.com', site: 'udio.com' },
  elevenlabs: { url: 'https://elevenlabs.io', site: 'elevenlabs.io' },
  geminiConsumer: { url: 'https://gemini.google.com', site: 'gemini.google.com' },
};

// ChatGPT path is a local counter, so the empty state asks the user to open
// chatgpt.com and chat — that's what populates the counter (stored under chatgpt).
export const COUNT_LOCALLY: Partial<Record<ProviderId, { url: string; site: string }>> = {
  chatgpt: { url: 'https://chatgpt.com', site: 'chatgpt.com' },
};

// ── Safari: reading through an open tab ──────────────────────────

/**
 * Safari reads the cookie sites only through an open tab of the site
 * (site-transport.ts). When there's none, or Safari won't run scripts in the
 * one that's open until it reloads, the popup says so plainly instead of
 * telling a signed-in user to sign in.
 */
export type TabWaitState = 'no-tab' | 'needs-reload';

/** The site the user should open for a provider (claude.ai, chatgpt.com, …). */
export function siteFor(id: ProviderId): { url: string; site: string } | null {
  return SIGN_IN[id] ?? COUNT_LOCALLY[id] ?? null;
}

/** Empty-state copy when there's no reading yet. */
export function tabWaitEmptyCopy(state: TabWaitState, displayName: string, site: string): string {
  return state === 'no-tab'
    ? `In Safari, Tokenomics reads your ${displayName} usage from an open ${site} tab. Open ${site} to see it here.`
    : `Reload your ${site} tab so Tokenomics can read your ${displayName} usage.`;
}

/**
 * The empty state's button. With no tab it opens the site; with a tab that
 * needs a reload it reloads that tab and brings it forward (popup.tsx).
 */
export function tabWaitCta(state: TabWaitState, site: string): string {
  return state === 'no-tab' ? `Open ${site} →` : `Reload ${site} tab`;
}

/** One line under an existing (older) reading. */
export function tabWaitNote(state: TabWaitState, site: string): string {
  return state === 'no-tab' ? `Open ${site} to update this reading.` : `Reload your ${site} tab to update this reading.`;
}

// Gemini is tracked by the Mac app but not yet sending real snapshots (Phase 2 deferred).
// Including it here means its row will appear once the bridge sends data for it.
export type SnapshotSource = 'web' | 'native';

export interface VisibleProvider {
  providerId: ProviderId;
  source: SnapshotSource;
  /** Null when the provider is visible but has no data from either source. */
  webSnapshot: ProviderUsageSnapshot | null;
  /** Null when there is no native snapshot for this provider. */
  nativeSnapshot: BridgeSnapshot | null;
  /** The provider's site refused the last read as signed out / expired. */
  signedOut: boolean;
}

type WebSnapshotMap = Partial<Record<ProviderId, ProviderUsageSnapshot>>;

/**
 * Build the ordered, filtered list of providers to display in the popup.
 *
 * Resolution rules (per provider):
 * 1. If visibility[id].enabled === false, omit entirely.
 * 2. Prefer the source with the more recent capturedAt (timestamp-wins).
 * 3. If only one source has data, use that source.
 * 4. If neither source has data, include the provider with source='web'
 *    (so the web-style EmptyState is shown) for web providers, or omit
 *    native-only providers that have no data (no point showing an empty
 *    native card if the Mac hasn't sent anything).
 *
 * Ordering: the saved tab order (`order`, synced with the Mac app); with none
 * saved, the default PROVIDERS order, which mirrors the Mac's.
 */
export function buildVisibleProviders(args: {
  visibility: Record<string, ProviderVisibilitySetting>;
  webSnapshots: WebSnapshotMap;
  nativeSnapshots: Record<string, BridgeSnapshot>;
  order?: readonly string[];
  /**
   * Web providers whose last read was refused as signed out. Their stored
   * reading is old news, so it's treated as no data (the sign-in state shows).
   */
  signedOut?: ReadonlySet<ProviderId>;
}): VisibleProvider[] {
  const { visibility, webSnapshots, nativeSnapshots, order } = args;
  const signedOut = args.signedOut ?? new Set<ProviderId>();
  const result: VisibleProvider[] = [];

  // Helper: check if a provider is enabled. Default is true when no entry exists.
  function isEnabled(id: ProviderId): boolean {
    const entry = visibility[id];
    if (!entry) return true;
    return entry.enabled;
  }

  // Web providers — always included when enabled (even with no data).
  for (const id of WEB_PROVIDERS) {
    if (!isEnabled(id)) continue;

    const isSignedOut = signedOut.has(id);
    const webSnap = isSignedOut ? null : (webSnapshots[id] ?? null);
    const nativeSnap = nativeSnapshots[id] ?? null;

    const source = pickSource(webSnap, nativeSnap);
    result.push({ providerId: id, source, webSnapshot: webSnap, nativeSnapshot: nativeSnap, signedOut: isSignedOut });
  }

  // Native-only providers — only shown when enabled AND have native data.
  for (const id of NATIVE_ONLY_PROVIDERS) {
    if (!isEnabled(id)) continue;

    // Native-only providers have no web reader.
    const nativeSnap = nativeSnapshots[id] ?? null;

    // For native-only providers, omit the row entirely when there is no data yet.
    // The user hasn't connected the Mac app (or the provider is disabled there).
    if (!nativeSnap) continue;

    result.push({ providerId: id, source: 'native', webSnapshot: null, nativeSnapshot: nativeSnap, signedOut: false });
  }

  return sortByOrder(result, (vp) => vp.providerId, order);
}

/**
 * Given both possible snapshots for a provider, returns whether to use the
 * web or native source. The source with the more recent capturedAt wins.
 * Web snapshot capturedAt is a millisecond epoch; native capturedAt is ISO 8601.
 */
function pickSource(
  webSnap: ProviderUsageSnapshot | null,
  nativeSnap: BridgeSnapshot | null,
): SnapshotSource {
  if (!webSnap && !nativeSnap) return 'web';
  if (!nativeSnap) return 'web';
  if (!webSnap) return 'native';

  // Compare: web capturedAt is a number (ms); native capturedAt is ISO 8601 string.
  const webMs = webSnap.capturedAt; // already a number
  const nativeMs = new Date(nativeSnap.capturedAt).getTime();

  return nativeMs > webMs ? 'native' : 'web';
}

/**
 * Convert a BridgeWindow (utilization 0-1) to the WindowUsage shape
 * (utilization 0-100) that the existing UsageBar component expects.
 * Only used at the render layer — storage shape is unchanged.
 */
export function bridgeWindowToWindowUsage(w: BridgeSnapshot['shortWindow']): {
  label: string;
  utilization: number;
  resetsAt: string;
  windowDurationSec: number;
  sublabelOverride?: string;
  showsResetWithOverride?: boolean;
} {
  return {
    label: w.label,
    utilization: w.utilization * 100, // 0-1 → 0-100
    resetsAt: w.resetsAt,
    windowDurationSec: w.windowDurationSec,
    ...(w.sublabelOverride !== undefined ? { sublabelOverride: w.sublabelOverride } : {}),
    ...(w.showsResetWithOverride ? { showsResetWithOverride: true } : {}),
  };
}

/**
 * Tells callers whether a given provider ID is web-fetchable by the extension
 * (and thus should show the web-style empty state when data is missing).
 */
export function isWebProvider(id: ProviderId): boolean {
  return (WEB_PROVIDERS as readonly string[]).includes(id);
}

// ── Refresh result ───────────────────────────────────────────────

/**
 * One line for the footer after Refresh, or null when everything refreshed.
 * `displayName` maps a provider id to its user-facing name.
 */
export function refreshNotice(
  response: ExtensionResponse | undefined,
  displayName: (id: string) => string,
): string | null {
  if (!response) return 'Couldn’t refresh';
  if (response.kind === 'REFRESH_BACKOFF') {
    const at = new Date(response.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return `Rate-limited until ${at}`;
  }
  if (response.kind === 'REFRESH_FAILED') return 'Couldn’t refresh';
  if (response.kind === 'REFRESH_COMPLETE' && response.failed && response.failed.length > 0) {
    return `Couldn’t refresh ${response.failed.map(displayName).join(', ')}`;
  }
  return null;
}

// ── Refresh arrow spin ───────────────────────────────────────────

/** One linear turn while a refresh runs (the Mac's refreshSpin is 0.6s). */
export const REFRESH_TURN_MS = 650;

/**
 * CSS `ease-out` (cubic-bezier(0, 0, 0.58, 1)) starts at 1 / 0.58 of its
 * average speed. Stretching the last turn by this keeps the arrow at the
 * running spin's speed at hand-off, so it slows down instead of lurching.
 */
const EASE_OUT_START_SPEED = 1 / 0.58;

/**
 * Clockwise rotation in [0, 360) from a computed `transform` value
 * ("none" or "matrix(a, b, c, d, e, f)"); 0 when it can't be read.
 */
export function rotationDegrees(transform: string): number {
  const match = /^matrix\(([^)]+)\)$/.exec(transform.trim());
  if (!match) return 0;
  const [a, b] = (match[1] ?? '').split(',').map(Number);
  if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b)) return 0;
  const deg = (Math.atan2(b, a) * 180) / Math.PI;
  return deg < 0 ? deg + 360 : deg;
}

/** How long the ease-out from `fromDeg` back to upright takes. */
export function settleDurationMs(fromDeg: number): number {
  const remaining = (360 - fromDeg) / 360;
  return remaining * REFRESH_TURN_MS * EASE_OUT_START_SPEED;
}

// ── Display-mode menu fit ────────────────────────────────────────

/** Space between the footer button and the menu (popup.css `.display-mode__panel`). */
export const MENU_ANCHOR_GAP_PX = 4;
/** Space kept between the menu and the popup's top edge. */
export const MENU_EDGE_MARGIN_PX = 8;
/** Chrome and Edge stop growing an extension popup at 600px tall. */
export const POPUP_MAX_HEIGHT_PX = 600;

export interface MenuFit {
  /** Height to hold the popup at while the menu is open, so the browser grows it. */
  popupMinHeight: number;
  /** Tallest the menu can be in the popup as it is now; it scrolls past this. */
  panelMaxHeight: number;
}

/**
 * The menu opens upward from a button on the popup's bottom edge, and a popup
 * can't draw outside its own window. So the popup grows (up to the browser's
 * cap) to fit the whole menu, and the menu scrolls within whatever room it
 * gets. `menuHeight` is the menu's full height; `anchorTop` is the button's
 * top in the current viewport. The answer doesn't change once the popup has
 * grown, so it's safe to recompute on every resize.
 */
export function displayMenuFit(args: {
  menuHeight: number;
  anchorTop: number;
  viewportHeight: number;
}): MenuFit {
  const { menuHeight, anchorTop, viewportHeight } = args;
  const belowAnchor = Math.max(0, viewportHeight - anchorTop);
  const needed = Math.ceil(menuHeight + MENU_ANCHOR_GAP_PX + MENU_EDGE_MARGIN_PX + belowAnchor);
  return {
    popupMinHeight: Math.min(needed, POPUP_MAX_HEIGHT_PX),
    panelMaxHeight: Math.max(0, Math.floor(anchorTop - MENU_ANCHOR_GAP_PX - MENU_EDGE_MARGIN_PX)),
  };
}

// ── Mac app banner ───────────────────────────────────────────────

/** Beyond this the last exchange is too old to call the Mac app connected. */
export const BRIDGE_STALE_MS = 5 * 60 * 1000;

/**
 * - `note`: no Mac app seen (or not recently), or the host says there's no menu-bar
 *   app on this Mac — the extension works on its own.
 * - `hostError`: the Mac host answers but refuses the sync (ok:false) — reachable,
 *   not syncing, so it must not read as connected.
 * - `macNotRunning`: the host answered, but says the menu-bar app isn't running,
 *   so nothing is syncing and its numbers aren't live.
 * - `unstable`: connected, with recent errors.
 * - `connected`: a recent exchange succeeded.
 */
export type BridgeBannerKind = 'note' | 'hostError' | 'macNotRunning' | 'unstable' | 'connected';

export function bridgeBannerKind(state: BridgeState | null, now: number): BridgeBannerKind | null {
  if (!state) return null;
  const { lastSuccessAt, lastHostError, status } = state;
  const hostErrorIsLatest =
    !!lastHostError && (lastSuccessAt === null || lastHostError.at >= lastSuccessAt);
  if (hostErrorIsLatest && now - lastHostError.at < BRIDGE_STALE_MS) return 'hostError';
  const isConnected = lastSuccessAt !== null && now - lastSuccessAt < BRIDGE_STALE_MS;
  if (!isConnected) return 'note';
  if (state.macAppRunning === false) return isMacAppAbsent(state) ? 'note' : 'macNotRunning';
  return status.slice(-5).some((e) => e.level === 'error') ? 'unstable' : 'connected';
}

/**
 * "No menu-bar app on this Mac" (Safari-only App Store user, or uninstalled) — the
 * extension works on its own, so that's a note, not a warning to open an app they
 * don't have. Hosts that predate `macAppPresent` give it away another way: the Safari
 * handler reports version "unknown" exactly when there's no mac-side.json, while the
 * Chromium host reports its own bundle version.
 */
function isMacAppAbsent(state: BridgeState): boolean {
  if (typeof state.macAppPresent === 'boolean') return !state.macAppPresent;
  return state.lastMacAppVersion === 'unknown';
}

/**
 * Native (Mac-read) snapshots to show. When the host says the menu-bar app isn't
 * running, its last numbers are not live, so none are shown. An older host that
 * doesn't say (null/absent) keeps today's behaviour.
 */
export function liveNativeSnapshots(
  state: BridgeState | null,
  nativeSnapshots: Record<string, BridgeSnapshot>,
): Record<string, BridgeSnapshot> {
  return state?.macAppRunning === false ? {} : nativeSnapshots;
}

// Re-export the full list for consumers that need to enumerate all known providers.
export { PROVIDERS };
