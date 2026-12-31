import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type { BridgeSnapshot, ProviderOrderSetting, ProviderVisibilitySetting } from '../bridge-types';
import type { BridgeState } from '../bridge';
import type { ExtensionMessage, ExtensionResponse } from '../messages';
import {
  computePace,
  formatTimeUntilReset,
  hasWindowReset,
  type ProviderUsageSnapshot,
  type UsageCredits,
  type WindowUsage,
} from '../snapshot';
import {
  getChatGPTSnapshot,
  getClaudeSnapshot,
  getGeminiConsumerSnapshot,
  getMidjourneySnapshot,
  getElevenLabsSnapshot,
  getGrokSnapshot,
  getPerplexitySnapshot,
  getLeonardoSnapshot,
  getSunoSnapshot,
  getUdioSnapshot,
  getPinnedProvider,
  getSelectedTab,
  getSignedOutProviders,
  AUTH_STORAGE_KEYS,
  grantConsent,
  hasConsent,
  setPinnedProvider,
  setSelectedTab,
} from '../storage';
import { useTextLabels } from '../label-mode';
import { withTimeout } from '../timeout';
import { applyIncomingOrder, effectiveOrder, groupByBrand, stampUserOrder } from '../provider-order';
import { isProviderId, PROVIDER_META, type ProviderId } from '../types';

function displayNameOf(id: string): string {
  return isProviderId(id) ? PROVIDER_META[id].displayName : id;
}
import { BridgeBanner } from './components/BridgeBanner';
import { ConsentScreen } from './components/ConsentScreen';
import { EmptyState, type SiteAccessNeed } from './components/EmptyState';
import { RequirementNote } from './components/RequirementNote';
import { macRequirement } from '../requirements';
import { hostOf, missingOrigins, PROVIDER_ORIGINS, SAFARI_BUILD } from '../site-access';
import { Header } from './components/Header';
import { NativeFooter } from './components/NativeFooter';
import { TabWaitNote } from './components/TabWaitNote';
import { isTabReadProvider, SITE_REQUESTS } from '../site-requests';
import { pickSiteTab } from '../tab-fetch';
import { applySiteTabStateChanges, parseSiteTabStates, SITE_TAB_STATE_KEYS, type SiteTabStates } from '../site-tab-state';
import { ProviderTabBar } from './components/ProviderTabBar';
import { SyncFooter } from './components/SyncFooter';
import { UsageBar } from './components/UsageBar';
import { getGroupByCompany, getPopupColor, getTextSize, POPUP_COLOR_KEY, TEXT_SIZE_KEY } from '../storage';
import { applyPopupColor, parsePopupColor } from '../popup-color';
import { applyTextSize, parseTextSize } from '../text-size';
import {
  bridgeBannerKind,
  buildVisibleProviders,
  bridgeWindowToWindowUsage,
  COMPANY_GROUPS,
  memberHasNothingCurrent,
  refreshNotice,
  liveNativeSnapshots,
  siteFor,
  tabWaitNote,
  WEB_PROVIDERS,
  type VisibleProvider,
} from './popup-logic';

/**
 * Longest a manual Refresh may spin. Each in-tab request is limited to 20 s
 * (tab-fetch.ts), so this only ends a refresh that is stuck.
 */
const REFRESH_LIMIT_MS = 60_000;

// Set by build.mjs. Used directly so esbuild drops Safari-only tab code
// (reloadSiteTab) from the Chrome and Edge popup.
declare const __SAFARI_BUILD__: boolean;

// ── Theme ─────────────────────────────────────────────────────────

function applyTheme() {
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
}

// ── Storage helpers ───────────────────────────────────────────────

async function loadNativeSnapshots(): Promise<Record<string, BridgeSnapshot>> {
  const result = await browser.storage.local.get('nativeSnapshots');
  const raw = result['nativeSnapshots'];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, BridgeSnapshot>;
  }
  return {};
}

async function loadProviderVisibility(): Promise<Record<string, ProviderVisibilitySetting>> {
  const result = await browser.storage.local.get('providerVisibility');
  const raw = result['providerVisibility'];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, ProviderVisibilitySetting>;
  }
  return {};
}

async function loadBridgeState(): Promise<BridgeState | null> {
  const result = await browser.storage.local.get('bridgeState');
  const raw = result['bridgeState'];
  if (raw && typeof raw === 'object') return raw as BridgeState;
  return null;
}

// ── Snapshot rendering ────────────────────────────────────────────

/**
 * Bar values for a window. Once its reset has passed since the reading was taken,
 * the stored fill belongs to the old window (some readers only refresh while their
 * site's tab is open), so show it empty and "Resetting now" until a new reading
 * arrives. `capturedAt` is the reading's time (ms), per `hasWindowReset`.
 */
function barProps(w: WindowUsage, capturedAt: number | undefined) {
  if (hasWindowReset(w, capturedAt)) {
    return { label: w.label, utilization: 0, pace: 0, sublabel: 'Resetting now' };
  }
  return { label: w.label, utilization: w.utilization, pace: computePace(w), sublabel: formatTimeUntilReset(w) };
}

function renderUsageBars(snapshot: ProviderUsageSnapshot, note: string | null = null) {
  const capturedAt = snapshot.capturedAt;
  const short = snapshot.shortWindow;
  const long = snapshot.longWindow;
  return (
    <div class="usage-stack">
      <UsageBar {...barProps(short, capturedAt)} />
      {long ? (
        <>
          <div class="usage-stack__divider" />
          <UsageBar isLong {...barProps(long, capturedAt)} />
        </>
      ) : null}
      {(snapshot.extras.scopedWeekly ?? []).map((w) => (
        <>
          <div class="usage-stack__divider" />
          <UsageBar isLong {...barProps(w, capturedAt)} />
        </>
      ))}
      {snapshot.extras.usageCredits ? (
        <>
          <div class="usage-stack__divider" />
          <div class="usage-bar">
            <div class="usage-bar__header">
              <span class="usage-bar__label">Usage credits</span>
              <span class="usage-bar__value">{formatCredits(snapshot.extras.usageCredits)}</span>
            </div>
          </div>
        </>
      ) : null}
      {note ? <TabWaitNote text={note} /> : null}
    </div>
  );
}

function formatCredits(c: UsageCredits): string {
  // Intl throws on an empty/invalid currency code; fall back to a plain number.
  const validCurrency = /^[A-Z]{3}$/.test(c.currency);
  const fmt = (n: number) =>
    validCurrency
      ? new Intl.NumberFormat(undefined, { style: 'currency', currency: c.currency }).format(n)
      : n.toFixed(2);
  return c.limit !== null ? `${fmt(c.used)} of ${fmt(c.limit)}` : fmt(c.used);
}

function renderNativeBars(snap: BridgeSnapshot, showFooter = true) {
  const capturedAt = new Date(snap.capturedAt).getTime();
  const short: WindowUsage = bridgeWindowToWindowUsage(snap.shortWindow);
  const long: WindowUsage | null = snap.longWindow
    ? bridgeWindowToWindowUsage(snap.longWindow)
    : null;
  return (
    <div class="usage-stack">
      <UsageBar {...barProps(short, capturedAt)} />
      {long ? (
        <>
          <div class="usage-stack__divider" />
          <UsageBar isLong {...barProps(long, capturedAt)} />
        </>
      ) : null}
      {showFooter ? <NativeFooter /> : null}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────

type WebSnapshotMap = Partial<Record<ProviderId, ProviderUsageSnapshot>>;

function UsageApp() {
  const [selected, setSelected] = useState<ProviderId>(WEB_PROVIDERS[0]);
  const [pinned, setPinned] = useState<ProviderId | null>(null);
  const [webSnapshots, setWebSnapshots] = useState<WebSnapshotMap>({});
  const [nativeSnapshots, setNativeSnapshots] = useState<Record<string, BridgeSnapshot>>({});
  const [visibility, setVisibility] = useState<Record<string, ProviderVisibilitySetting>>({});
  const [tabOrder, setTabOrder] = useState<string[] | undefined>(undefined);
  const [bridgeState, setBridgeState] = useState<BridgeState | null>(null);
  const [signedOut, setSignedOut] = useState<ReadonlySet<ProviderId>>(new Set());
  // Safari only: providers waiting for their site's tab (site-tab-state.ts).
  const [tabWaits, setTabWaits] = useState<SiteTabStates>({});
  const [groupByCompany, setGroupByCompanyState] = useState<boolean>(true);

  useEffect(() => {
    void getGroupByCompany().then(setGroupByCompanyState);
    const handler = (changes: Record<string, browser.Storage.StorageChange>, area: string) => {
      if (area === 'local' && 'groupByCompany' in changes) {
        setGroupByCompanyState(changes['groupByCompany']?.newValue !== false);
      }
    };
    browser.storage.onChanged.addListener(handler);
    return () => browser.storage.onChanged.removeListener(handler);
  }, []);
  // ── Safari site access (empty outside the Safari build) ────────
  const [missingAccess, setMissingAccess] = useState<Partial<Record<ProviderId, string[]>>>({});
  const [blockedAccess, setBlockedAccess] = useState<ReadonlySet<ProviderId>>(new Set());
  useEffect(() => {
    if (!SAFARI_BUILD) return;
    const load = () => void loadMissingAccess().then(setMissingAccess);
    load();
    // Also covers grants made in Safari's own prompt or settings while the popup is open.
    browser.permissions.onAdded.addListener(load);
    browser.permissions.onRemoved.addListener(load);
    return () => {
      browser.permissions.onAdded.removeListener(load);
      browser.permissions.onRemoved.removeListener(load);
    };
  }, []);

  // Called straight from the click: Safari only shows its prompt during a user
  // gesture, so nothing may be awaited before `request`.
  const handleAllow = (provider: ProviderId) => {
    const origins = missingAccess[provider] ?? [];
    if (origins.length === 0) return;
    void browser.permissions
      .request({ origins })
      .catch(() => false)
      .then(async () => {
        // Re-check instead of trusting the answer: Safari resolves `true` without
        // asking for a site the user already set to Deny.
        const stillMissing = await missingOrigins(provider, browser.permissions);
        setMissingAccess((prev) => ({ ...prev, [provider]: stillMissing }));
        setBlockedAccess((prev) => {
          const next = new Set(prev);
          if (stillMissing.length > 0) next.add(provider);
          else next.delete(provider);
          return next;
        });
      });
  };

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  // Bumped when a refresh finishes; keys the body so its bars build in again.
  const [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    if (refreshNote === null) return;
    const id = setTimeout(() => setRefreshNote(null), 8000);
    return () => clearTimeout(id);
  }, [refreshNote]);
  const textLabels = useTextLabels();

  // ── Initial load from storage ──────────────────────────────────
  useEffect(() => {
    void getSelectedTab().then((stored) => {
      if (stored) setSelected(stored);
    });
    void getPinnedProvider().then(setPinned);
    void Promise.all([
      getClaudeSnapshot(),
      getChatGPTSnapshot(),
      getMidjourneySnapshot(),
      getGeminiConsumerSnapshot(),
      getElevenLabsSnapshot(),
      getGrokSnapshot(),
      getPerplexitySnapshot(),
      getLeonardoSnapshot(),
      getSunoSnapshot(),
      getUdioSnapshot(),
    ]).then(([claude, chatgpt, midjourney, geminiConsumer, elevenlabs, grok, perplexity, leonardo, suno, udio]) => {
      setWebSnapshots({
        ...(claude ? { claude } : {}),
        ...(chatgpt ? { chatgpt } : {}),
        ...(midjourney ? { midjourney } : {}),
        ...(geminiConsumer ? { geminiConsumer } : {}),
        ...(elevenlabs ? { elevenlabs } : {}),
        ...(grok ? { grok } : {}),
        ...(perplexity ? { perplexity } : {}),
        ...(leonardo ? { leonardo } : {}),
        ...(suno ? { suno } : {}),
        ...(udio ? { udio } : {}),
      });
    });
    void loadNativeSnapshots().then(setNativeSnapshots);
    void loadProviderVisibility().then(setVisibility);
    void browser.storage.local.get('providerOrder').then((r) => {
      setTabOrder((r['providerOrder'] as ProviderOrderSetting | undefined)?.order);
    });
    void loadBridgeState().then(setBridgeState);
    void getSignedOutProviders().then(setSignedOut);
    if (SAFARI_BUILD) {
      void browser.storage.local.get([...SITE_TAB_STATE_KEYS]).then((r) => setTabWaits(parseSiteTabStates(r)));
    }
    // Pull the Mac's latest (order, visibility, readings) as the popup opens; the
    // storage listeners below update the view when it lands.
    const sync: ExtensionMessage = { kind: 'SYNC_NOW' };
    void browser.runtime.sendMessage(sync).catch(() => {});
  }, []);

  // ── Live storage updates ───────────────────────────────────────
  useEffect(() => {
    const handler = (
      changes: Record<string, browser.Storage.StorageChange>,
      area: string,
    ) => {
      if (area !== 'local') return;

      if ('claudeSnapshot' in changes) {
        const next = changes['claudeSnapshot']?.newValue as ProviderUsageSnapshot | undefined;
        setWebSnapshots((prev) => ({ ...prev, claude: next ?? undefined }));
      }
      if ('chatgptSnapshot' in changes) {
        const next = changes['chatgptSnapshot']?.newValue as ProviderUsageSnapshot | undefined;
        setWebSnapshots((prev) => ({ ...prev, chatgpt: next ?? undefined }));
      }
      if ('midjourneySnapshot' in changes) {
        const next = changes['midjourneySnapshot']?.newValue as ProviderUsageSnapshot | undefined;
        setWebSnapshots((prev) => ({ ...prev, midjourney: next ?? undefined }));
      }
      if ('geminiConsumerSnapshot' in changes) {
        const next = changes['geminiConsumerSnapshot']?.newValue as ProviderUsageSnapshot | undefined;
        setWebSnapshots((prev) => ({ ...prev, geminiConsumer: next ?? undefined }));
      }
      if ('elevenLabsSnapshot' in changes) {
        const next = changes['elevenLabsSnapshot']?.newValue as ProviderUsageSnapshot | undefined;
        setWebSnapshots((prev) => ({ ...prev, elevenlabs: next ?? undefined }));
      }
      if ('grokSnapshot' in changes) {
        const next = changes['grokSnapshot']?.newValue as ProviderUsageSnapshot | undefined;
        setWebSnapshots((prev) => ({ ...prev, grok: next ?? undefined }));
      }
      if ('perplexitySnapshot' in changes) {
        const next = changes['perplexitySnapshot']?.newValue as ProviderUsageSnapshot | undefined;
        setWebSnapshots((prev) => ({ ...prev, perplexity: next ?? undefined }));
      }
      if ('leonardoSnapshot' in changes) {
        const next = changes['leonardoSnapshot']?.newValue as ProviderUsageSnapshot | undefined;
        setWebSnapshots((prev) => ({ ...prev, leonardo: next ?? undefined }));
      }
      if ('sunoSnapshot' in changes) {
        const next = changes['sunoSnapshot']?.newValue as ProviderUsageSnapshot | undefined;
        setWebSnapshots((prev) => ({ ...prev, suno: next ?? undefined }));
      }
      if ('udioSnapshot' in changes) {
        const next = changes['udioSnapshot']?.newValue as ProviderUsageSnapshot | undefined;
        setWebSnapshots((prev) => ({ ...prev, udio: next ?? undefined }));
      }
      if ('nativeSnapshots' in changes) {
        const next = changes['nativeSnapshots']?.newValue as Record<string, BridgeSnapshot> | undefined;
        if (next) setNativeSnapshots(next);
      }
      if ('providerVisibility' in changes) {
        const next = changes['providerVisibility']?.newValue as Record<string, ProviderVisibilitySetting> | undefined;
        if (next) setVisibility(next);
      }
      if ('providerOrder' in changes) {
        setTabOrder((changes['providerOrder']?.newValue as ProviderOrderSetting | undefined)?.order);
      }
      if (AUTH_STORAGE_KEYS.some((key) => key in changes)) {
        void getSignedOutProviders().then(setSignedOut);
      }
      if (SITE_TAB_STATE_KEYS.some((key) => key in changes)) {
        setTabWaits((prev) => applySiteTabStateChanges(prev, changes));
      }
      if ('bridgeState' in changes) {
        const next = changes['bridgeState']?.newValue as BridgeState | undefined;
        if (next) setBridgeState(next);
      }
    };

    browser.storage.onChanged.addListener(handler);
    return () => browser.storage.onChanged.removeListener(handler);
  }, []);

  // ── Derived provider list ──────────────────────────────────────
  const macConnected = bridgeBannerKind(bridgeState, Date.now()) === 'connected';
  const visibleProviders = buildVisibleProviders({
    visibility,
    webSnapshots,
    nativeSnapshots: liveNativeSnapshots(bridgeState, nativeSnapshots),
    order: tabOrder,
    signedOut,
  });

  // Group by company (on by default, like the Mac app): a company's Mac-only pool
  // (Codex CLI, Gemini CLI) shows inside its web tab (ChatGPT, Gemini) under its own
  // header, instead of as a separate tab. Only when both are present.
  const folded = groupByCompany
    ? COMPANY_GROUPS.filter(
        (g) =>
          visibleProviders.some((vp) => vp.providerId === g.tab) &&
          visibleProviders.some((vp) => vp.providerId === g.member),
      )
    : [];
  const foldedMembers = new Set<ProviderId>(folded.map((g) => g.member));
  const tabProviders = visibleProviders.filter((vp) => !foldedMembers.has(vp.providerId));

  const visibleProviderIds: readonly ProviderId[] = tabProviders.map((vp) => vp.providerId);

  // Guard selected tab — if visibility changes remove the current tab, fall back.
  const wanted: ProviderId = folded.find((g) => g.member === selected)?.tab ?? selected;
  const safeSelected: ProviderId = visibleProviderIds.includes(wanted)
    ? wanted
    : (visibleProviderIds[0] ?? WEB_PROVIDERS[0]);

  const currentEntry: VisibleProvider | undefined = visibleProviders.find(
    (vp) => vp.providerId === safeSelected,
  );

  // ── Tab handlers ───────────────────────────────────────────────
  const handleSelectTab = (provider: ProviderId) => {
    setSelected(provider);
    void setSelectedTab(provider);
  };

  // Cmd-drag on the tab bar. Only visible tabs move; hidden ones keep their slots in
  // the full order, the same "skip what isn't shown" rule the Mac sync uses.
  const handleReorder = (visibleOrder: ProviderId[], moved: ProviderId) => {
    void (async () => {
      const prev = (await browser.storage.local.get('providerOrder'))['providerOrder'] as
        | ProviderOrderSetting
        | undefined;
      // Same-brand tabs (e.g. Gemini + Google AI) travel together, matching the Mac's
      // single brand tab.
      const full = groupByBrand(
        applyIncomingOrder(visibleOrder, effectiveOrder(prev?.order)) as ProviderId[],
        moved,
      );
      await browser.storage.local.set({ providerOrder: stampUserOrder(full, prev) });
      const msg: ExtensionMessage = { kind: 'ORDER_CHANGED' };
      await browser.runtime.sendMessage(msg).catch(() => {});
    })();
  };

  const handleSetSmart = () => {
    setPinned(null);
    void setPinnedProvider(null);
  };

  const handleTogglePin = (provider: ProviderId) => {
    const next = pinned === provider ? null : provider;
    setPinned(next);
    void setPinnedProvider(next);
  };

  // ── Refresh handler ────────────────────────────────────────────
  const handleRefresh = async () => {
    setIsRefreshing(true);
    setRefreshNote(null);
    try {
      const message: ExtensionMessage = { kind: 'REFRESH_REQUESTED' };
      // Bounded, so a read that never finishes can't leave the button spinning;
      // past the limit it shows the usual "Couldn’t refresh".
      const response = (await withTimeout('refresh', REFRESH_LIMIT_MS, () => browser.runtime.sendMessage(message))) as
        | ExtensionResponse
        | undefined;
      if (response?.kind === 'REFRESH_FAILED') {
        console.warn('[tokenomics] refresh failed:', response.error);
      }
      setRefreshNote(refreshNotice(response, displayNameOf));
    } catch (err) {
      console.warn('[tokenomics] refresh dispatch failed', err);
      setRefreshNote(refreshNotice(undefined, displayNameOf));
    } finally {
      setIsRefreshing(false);
      setRefreshCount((n) => n + 1);
    }
  };

  const handleSettings = () => {
    void browser.runtime.openOptionsPage();
  };

  // ── Header meta — derived from the selected provider's snapshot ─
  const currentWebSnap = currentEntry?.webSnapshot ?? null;
  const currentNativeSnap = currentEntry?.nativeSnapshot ?? null;
  const useNative = currentEntry?.source === 'native' && currentNativeSnap !== null;

  const planLabel = useNative
    ? (currentNativeSnap?.planLabel ?? undefined)
    : (currentWebSnap?.planLabel ?? undefined);
  const estimated = !useNative && currentWebSnap?.estimated === true;

  const lastSynced: Date | null = useNative && currentNativeSnap
    ? new Date(currentNativeSnap.capturedAt)
    : currentWebSnap
      ? new Date(currentWebSnap.capturedAt)
      : null;

  function tabWaitNoteFor(id: ProviderId): string | null {
    const state = tabWaits[id];
    const site = state ? siteFor(id) : null;
    return state && site ? tabWaitNote(state, site.site) : null;
  }

  // ── Render body ────────────────────────────────────────────────
  function renderBody() {
    if (!currentEntry) {
      return <EmptyState provider={safeSelected} />;
    }

    if (currentEntry.source === 'native' && currentNativeSnap) {
      return renderNativeBars(currentNativeSnap);
    }

    const group = folded.find((g) => g.tab === safeSelected);
    const memberSnap = group
      ? visibleProviders.find((vp) => vp.providerId === group.member)?.nativeSnapshot
      : null;
    if (group && currentEntry.source === 'web' && currentWebSnap && memberSnap && !memberHasNothingCurrent(memberSnap)) {
      // Same as the Mac's company tab: a labelled group per pool, in the saved order.
      const order = effectiveOrder(tabOrder);
      const cliFirst = order.indexOf(group.member) < order.indexOf(group.tab);
      const web = (
        <section class="pool-group">
          <div class="pool-group__header">{group.tabTitle}</div>
          {renderUsageBars(currentWebSnap, tabWaitNoteFor(safeSelected))}
        </section>
      );
      const cli = (
        <section class="pool-group">
          <div class="pool-group__header">{group.memberTitle}</div>
          {renderNativeBars(memberSnap)}
        </section>
      );
      return (
        <div class="pool-groups">
          {cliFirst ? cli : web}
          {cliFirst ? web : cli}
        </div>
      );
    }

    // The company's Mac-only pool with no Mac app: say what it needs under its own header.
    const needs = groupByCompany && !macConnected
      ? COMPANY_GROUPS.find((g) => g.tab === safeSelected && visibility[g.member]?.enabled !== false)
      : undefined;
    const needsWhat = needs ? macRequirement(needs.member) : null;
    if (needs && needsWhat && currentEntry.source === 'web' && currentWebSnap && !currentWebSnap.noSubscription) {
      return (
        <div class="pool-groups">
          <section class="pool-group">
            <div class="pool-group__header">{needs.tabTitle}</div>
            {renderUsageBars(currentWebSnap, tabWaitNoteFor(safeSelected))}
          </section>
          <section class="pool-group">
            <div class="pool-group__header">{needs.memberTitle}</div>
            <RequirementNote requirement={needsWhat} />
          </section>
        </div>
      );
    }

    // A 0% bar would suggest an allowance there is none of.
    if (currentEntry.source === 'web' && currentWebSnap?.noSubscription) {
      return (
        <div class="empty-state">
          <p class="empty-state__copy">
            No active {PROVIDER_META[safeSelected].displayName} subscription.
          </p>
        </div>
      );
    }
    if (currentEntry.source === 'web' && currentWebSnap) {
      return renderUsageBars(currentWebSnap, tabWaitNoteFor(safeSelected));
    }
    const tabWait = tabWaits[safeSelected];

    // No data from either source.
    const missing = missingAccess[safeSelected] ?? [];
    const access: SiteAccessNeed | undefined =
      missing.length > 0
        ? { state: blockedAccess.has(safeSelected) ? 'blocked' : 'needed', hosts: missing.map(hostOf) }
        : undefined;
    return (
      <EmptyState
        provider={safeSelected}
        isNativeSource={currentEntry.source === 'native'}
        signedOut={currentEntry.signedOut}
        tabWait={tabWait}
        onReloadTab={__SAFARI_BUILD__ ? () => void reloadSiteTab(safeSelected) : undefined}
        access={access}
        onAllow={() => handleAllow(safeSelected)}
      />
    );
  }

  return (
    <div class="popup">
      <Header planLabel={planLabel} estimated={estimated} />

      <BridgeBanner bridgeState={bridgeState} />

      <ProviderTabBar
        selected={safeSelected}
        visibleProviderIds={visibleProviderIds}
        onSelect={handleSelectTab}
        textLabels={textLabels}
        onReorder={handleReorder}
      />

      {/* Remounts on tab switch and after a refresh, so the bars and pace dots
          build in from the left instead of sliding from the last tab's values. */}
      <main class="popup__body" key={`${safeSelected}:${refreshCount}`}>
        {renderBody()}
      </main>

      <SyncFooter
        lastSynced={lastSynced}
        notice={refreshNote}
        isLoading={isRefreshing}
        onRefresh={handleRefresh}
        onSettings={handleSettings}
        visibleProviders={visibleProviderIds}
        pinnedProvider={pinned}
        onSetSmart={handleSetSmart}
        onTogglePin={handleTogglePin}
      />
    </div>
  );
}

/**
 * Safari, "needs reload": reloads the tab the background would read through
 * and brings it forward; its load then starts a read (site-opened.ts). If that
 * tab has gone meanwhile, opens the site instead.
 */
async function reloadSiteTab(provider: ProviderId): Promise<void> {
  const site = siteFor(provider);
  if (!site) return;
  if (isTabReadProvider(provider)) {
    const { origin, tabPattern } = SITE_REQUESTS[provider];
    const tabId = pickSiteTab(await browser.tabs.query({ url: tabPattern }), origin);
    if (tabId !== null) {
      await browser.tabs.reload(tabId);
      await browser.tabs.update(tabId, { active: true });
      return;
    }
  }
  await browser.tabs.create({ url: site.url });
}

/** Each provider's sites Safari hasn't allowed yet (providers with none left out). */
async function loadMissingAccess(): Promise<Partial<Record<ProviderId, string[]>>> {
  const providers = Object.keys(PROVIDER_ORIGINS) as ProviderId[];
  const missing = await Promise.all(providers.map((p) => missingOrigins(p, browser.permissions)));
  const result: Partial<Record<ProviderId, string[]>> = {};
  providers.forEach((p, i) => {
    if ((missing[i] ?? []).length > 0) result[p] = missing[i];
  });
  return result;
}

applyTheme();
window
  .matchMedia('(prefers-color-scheme: dark)')
  .addEventListener('change', applyTheme);

// Asked for before the consent check below, so it lands before the first
// paint; also follows a change made in settings while the popup is open.
void getTextSize().then((size) => applyTextSize(document.documentElement, size));
void getPopupColor().then((color) => applyPopupColor(document.documentElement, color));
browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && TEXT_SIZE_KEY in changes) {
    applyTextSize(document.documentElement, parseTextSize(changes[TEXT_SIZE_KEY]?.newValue));
  }
  if (area === 'local' && POPUP_COLOR_KEY in changes) {
    applyPopupColor(document.documentElement, parsePopupColor(changes[POPUP_COLOR_KEY]?.newValue));
  }
});

/** Shows the consent screen until the user agrees, then the usage popup. */
function App() {
  // null while the stored answer loads — render nothing rather than flash.
  const [consented, setConsented] = useState<boolean | null>(null);

  useEffect(() => {
    void hasConsent().then(setConsented);
  }, []);

  const handleAgree = async () => {
    await grantConsent();
    const message: ExtensionMessage = { kind: 'CONSENT_GRANTED' };
    await browser.runtime.sendMessage(message).catch(() => undefined);
    setConsented(true);
  };

  if (consented === null) return null;
  if (!consented) {
    return (
      <div class="popup">
        <ConsentScreen onAgree={() => void handleAgree()} />
      </div>
    );
  }
  return <UsageApp />;
}

const root = document.getElementById('app');
if (root) render(<App />, root);
