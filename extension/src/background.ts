// Must stay the first import: in --diagnostics builds it reports this start
// before any other module runs (see diagnostics/boot.ts).
import { bootLine, reportCrash } from './diagnostics/boot';
import browser from 'webextension-polyfill';
import { dropPrivateMessage } from './private-windows';
import {
  AuthError as ChatGPTAuthError,
  deriveSnapshot,
  detectChatGPTPlan,
  fetchExactChatGPTReading,
  type ChatGPTCaps,
  pruneEvents,
  type ChatGPTMessageEvent,
} from './chatgpt';
import { AuthError, fetchClaudeUsage, RateLimitError } from './claude';
import { AuthError as MJAuthError, fetchMidjourneyUsage, RateLimitError as MJRateLimitError } from './midjourney';
import { AuthError as ELAuthError, fetchElevenLabsUsage, RateLimitError as ELRateLimitError } from './elevenlabs';
import { AuthError as GrokAuthError, fetchGrokUsage, RateLimitError as GrokRateLimitError, type GrokPlanInfo } from './grok';
import { AuthError as UdioAuthError, fetchUdioUsage, type MonthlyPool, RateLimitError as UdioRateLimitError } from './udio';
import { AuthError as PxAuthError, fetchPerplexityUsage, RateLimitError as PxRateLimitError, type PerplexityPlan } from './perplexity';
import { AuthError as LeoAuthError, fetchLeonardoSessionCredentials, fetchLeonardoUsage, fetchLeonardoUsageWithApiKey, RateLimitError as LeoRateLimitError } from './leonardo';
import { applyRenewal, trackRenewal } from './renewal';
import { skipForBackoff, type PollTrigger } from './poll-gate';

// Daily free top-ups that must not be mistaken for the monthly refill (see renewal.ts).
const SUNO_DAILY_CREDITS = 50;
const LEONARDO_DAILY_TOKENS = 150;

import { hasBillingNumbers as hasSunoBillingNumbers, mapToSnapshot as mapSunoSnapshot, toRenewalPoll as sunoRenewalPoll, type SunoBilling } from './suno';
import type { ExtensionMessage, ExtensionResponse } from './messages';
import { collectDiagnostics } from './diagnostics/checks';
import { describeOrphanProbe, orphanProbeInPage } from './diagnostics/orphan-probe';
import { describeUnknownWindows, describeWindowShape, isPlausibleGeminiSnapshot, type UnknownWindowFact } from './gemini';
import { withTimeout } from './timeout';
import { describeError } from './diagnostics/report';
import { maybeRunAutoSelfTest, scheduleAutoSelfTest, SELF_TEST_ALARM } from './diagnostics/auto-run';
import { registerSelfTestReader } from './diagnostics/read-checks';
import type { ProviderUsageSnapshot } from './snapshot';
import { sendBridgeBatch, scheduleBridgeSend, registerRefreshWebProvidersHandler, sendRevokeNotice } from './bridge';
import {
  getBackoff,
  getPlanCache,
  setPlanCache,
  clearChatGPTSnapshot,
  getChatGPTEvents,
  getChatGPTPlanEffective,
  getChatGPTSnapshot,
  getClaudeSnapshot,
  getGeminiConsumerSnapshot,
  getMidjourneyBackoff,
  getMidjourneySnapshot,
  getPinnedProvider,
  setBackoff,
  setChatGPTEvents,
  setChatGPTPlanAuto,
  setChatGPTPlanOverride,
  setChatGPTSnapshot,
  setChatGPTAuth,
  getSignedOutProviders,
  AUTH_STORAGE_KEYS,
  setClaudeAuth,
  setClaudeSnapshot,
  setGeminiConsumerSnapshot,
  setMidjourneyAuth,
  setMidjourneyBackoff,
  setMidjourneySnapshot,
  getElevenLabsBackoff,
  getElevenLabsSnapshot,
  setElevenLabsAuth,
  setElevenLabsBackoff,
  setElevenLabsSnapshot,
  getElevenLabsFirebaseToken,
  setElevenLabsFirebaseToken,
  clearElevenLabsFirebaseToken,
  clearLeonardoCredentials,
  getGrokBackoff,
  getGrokSnapshot,
  setGrokAuth,
  setGrokBackoff,
  setGrokSnapshot,
  getPerplexityBackoff,
  getPerplexitySnapshot,
  setPerplexityAuth,
  setPerplexityBackoff,
  setPerplexitySnapshot,
  getPerplexityCaps,
  setPerplexityCaps,
  getLeonardoBackoff,
  getRenewal,
  setRenewal,
  getLeonardoSnapshot,
  setLeonardoAuth,
  setLeonardoBackoff,
  setLeonardoSnapshot,
  getLeonardoCredentials,
  getApiKey,
  getApiKeyRemoved,
  canStoreApiKeyNow,
  setApiKey,
  removeApiKey,
  type ApiKeyProvider,
  getSunoSnapshot,
  setSunoSnapshot,
  getUdioBackoff,
  getUdioSnapshot,
  setUdioAuth,
  setUdioBackoff,
  setUdioSnapshot,
  setLeonardoCredentials,
  hasConsent,
  setProviderData,
  clearSecrets,
  migrateSecrets,
  lookupApiKey,
} from './storage';
import { keyStoreFailure } from './secrets';
import { describeReinject, reinjectOpenTabs, type ReinjectApi } from './reinject';
import { isConsentGranted } from './consent-state';
import type { ProviderId } from './types';
import type { ProviderVisibilitySetting } from './bridge-types';
import { pickBadgeValue } from './badge';
import { registerMainWorldScripts, toRegisteredScripts, type ManifestContentScript } from './main-world-scripts';
import { askPageReadersToReadNow, describePageReads, settlePong } from './page-readers';
import {
  checkStalePageReaders,
  clearOneShotSite,
  continueInstallProbe,
  pageReadWaiters,
  registerOneShotStores,
  repairOptions,
  startInstallProbe,
} from './page-reader-background';
import { clearRecentReadings, isDuplicateReading, rememberReading } from './duplicate-readings';
import { missingOrigins, providersForOrigins } from './site-access';
import { clearSiteTabState, noteSiteTabState, siteAccessFor, type SiteAccess } from './site-transport';
import type { TabReadProvider } from './site-requests';
import type { ReadOutcome } from './read-outcome';
import { formatTraceLine, startTrace, type TraceRecorder, type TraceTrigger } from './read-trace-core';
import { OPTIONAL_ENDPOINTS, traceReadError, traceReadOk, traceStored, tracedFetch } from './read-trace-fetch';
import { installTraceStore, onTraceStorageChange, resetTraceStore } from './read-trace-store';
import { holdForReadNow, tracePageReads } from './page-read-trace';
import { lastTabTrace } from './tab-fetch';
import { directFetch } from './site-fetch';

const CLAUDE_ALARM = 'claude-poll';
const MIDJOURNEY_ALARM = 'midjourney-poll';
const ELEVENLABS_ALARM = 'elevenlabs-poll';
const GROK_ALARM = 'grok-poll';
const PERPLEXITY_ALARM = 'perplexity-poll';
const LEONARDO_ALARM = 'leonardo-poll';
const UDIO_ALARM = 'udio-poll';
const PLAN_REDETECT_ALARM = 'chatgpt-plan-redetect';
const CHATGPT_ALARM = 'chatgpt-poll';
const BRIDGE_HEARTBEAT_ALARM = 'bridgeHeartbeat';
const REVOKE_NOTICE_TIMEOUT_MS = 5_000;
const POLL_PERIOD_MIN = 5;
const MIDJOURNEY_POLL_PERIOD_MIN = 10; // less frequent — billing data changes slowly
const ELEVENLABS_POLL_PERIOD_MIN = 10; // monthly billing window, no need to poll rapidly
const GROK_POLL_PERIOD_MIN = 5;        // daily rolling window — poll at standard cadence
const PERPLEXITY_POLL_PERIOD_MIN = 5;  // daily window
const UDIO_POLL_PERIOD_MIN = 10;       // daily/monthly counters change slowly
const LEONARDO_POLL_PERIOD_MIN = 10;   // token balance changes slowly; gated on cached creds
const PLAN_REDETECT_PERIOD_MIN = 60 * 24; // re-check plan once a day
// Codex usage changes from the CLI/IDE too, not only from chats on chatgpt.com,
// so re-read /wham/usage on a timer instead of waiting for a chat message.
const CHATGPT_POLL_PERIOD_MIN = 10;

// Exponential backoff: 5m → 10m → 20m → 40m → 60m (cap)
const BACKOFF_INITIAL_MS = 5 * 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;

console.log('[tokenomics] service worker booted');

// Every read leaves a status-only trace (read-trace-core.ts), kept per
// provider for the diagnostics report. Self-test builds also log each one.
installTraceStore(__DIAGNOSTICS__ ? (trace) => bootLine(formatTraceLine(trace)) : undefined);

// Register the command handler so bridge.ts can trigger re-polls without
// importing background.ts (which would create a circular dependency).
registerRefreshWebProvidersHandler(async () => {
  if (!(await hasConsent())) return;
  detach(pollClaude('manual', 'mac-request'));
  detach(pollMidjourney('manual', 'mac-request'));
  detach(pollElevenLabs('manual', 'mac-request'));
  detach(pollGrok('manual', 'mac-request'));
  detach(pollPerplexity('manual', 'mac-request'));
  detach(pollLeonardo('manual', 'mac-request'));
  detach(pollUdio('manual', 'mac-request'));
  detach(recomputeChatGPTSnapshot('mac-request'));
  // geminiConsumer is content-script-driven — no manual re-fetch available.
  // leonardo re-fetches from cached creds (skips silently if none yet).
});

void sendBridgeBatch('ping').catch(() => undefined);

// Only the Safari bundle carries MAIN-world scripts (see below), so this marks
// the Safari build without sniffing the user agent. It picks the wording when a
// key can't be stored (see keyStoreFailure in secrets.ts).
const SAFARI_BUILD = __SAFARI_MAIN_WORLD_SCRIPTS__ !== null;
// The same fact as a build define (build.mjs), for checks esbuild can fold away.
declare const __SAFARI_BUILD__: boolean;

// Every worker start: older versions kept tokens and API keys in plaintext on
// disk. Idempotent; a failure leaves things for the next start.
void migrateSecrets(SAFARI_BUILD).catch((err) => console.warn('[tokenomics] could not migrate stored secrets', err));

// The Safari build's MAIN-world scripts (see main-world-scripts.ts). build.mjs
// sets this only for Safari; it is null for Chrome and Edge, so esbuild drops
// the block from their bundles.
declare const __SAFARI_MAIN_WORLD_SCRIPTS__: ManifestContentScript[] | null;
if (__SAFARI_MAIN_WORLD_SCRIPTS__) {
  registerMainWorldScripts(toRegisteredScripts(__SAFARI_MAIN_WORLD_SCRIPTS__), browser.scripting).catch((err) =>
    console.warn('[tokenomics] could not register MAIN-world scripts', err),
  );
}

function startAllReaders(why: TraceTrigger): void {
  detach(pollClaude('install', why));
  detach(pollMidjourney('install', why));
  detach(pollElevenLabs('install', why));
  detach(pollGrok('install', why));
  detach(pollPerplexity('install', why));
  detach(pollLeonardo('install', why));
  detach(pollUdio('install', why));
  detach(redetectChatGPTPlan('install', why));
}

async function reinjectScriptsAfterInstall(): Promise<void> {
  const scripting = (browser as unknown as { scripting?: ReinjectApi['scripting'] }).scripting;
  if (typeof scripting?.executeScript !== 'function') return;
  const reports = await reinjectOpenTabs(
    { tabs: browser.tabs as unknown as ReinjectApi['tabs'], permissions: browser.permissions, scripting },
    hasConsent,
  ).catch((err) => {
    reportCrash('putting content scripts back after install', err);
    return [];
  });
  if (__DIAGNOSTICS__) bootLine(`reinject after install: ${describeReinject(reports)}`);
}

browser.runtime.onInstalled.addListener(async (details) => {
  // Content scripts in tabs open before this install or update are cut off
  // (or were never there). Ask those tabs to read now; one with no live copy
  // gets its scripts back (page-reader-background.ts). Not for a browser
  // update (Chrome's `chrome_update`), where every tab keeps its copy.
  const probeStarted = Date.now();
  const ownChange = details.reason === 'install' || details.reason === 'update';
  if (ownChange) void startInstallProbe()
    .then((summary) => {
      if (summary) tracePageReads(summary, 'install', probeStarted);
      if (__DIAGNOSTICS__ && summary) bootLine(`install probe: ${describePageReads(summary)}`);
    })
    .catch((err) => reportCrash('probing page readers after install', err));
  // The other sites' scripts in already-open tabs (reinject.ts). Chrome and Edge only.
  if (ownChange && !SAFARI_BUILD) void reinjectScriptsAfterInstall();
  await scheduleAlarms();
  // Fires on install AND update, so a new consent version is asked for too.
  // Nothing is read until the user agrees on the consent screen.
  if (!(await hasConsent())) {
    void browser.runtime.openOptionsPage();
    return;
  }
  startAllReaders('install');
});

/**
 * Read one provider now, respecting a rate-limit backoff. Used when a site's
 * activity or a new site grant means there is something fresh to read.
 * Gemini and Suno are read from their own pages, so they have no entry.
 */
const READ_NOW: Partial<Record<ProviderId, (why: TraceTrigger) => Promise<unknown>>> = {
  chatgpt: (why) => recomputeChatGPTSnapshot(why),
  claude: (why) => pollClaude('activity', why),
  grok: (why) => pollGrok('activity', why),
  perplexity: (why) => pollPerplexity('activity', why),
  midjourney: (why) => pollMidjourney('activity', why),
  udio: (why) => pollUdio('activity', why),
  leonardo: (why) => pollLeonardo('activity', why),
  elevenlabs: (why) => pollElevenLabs('activity', why),
};

/**
 * Starts READ_NOW's read for `provider` if it has one. Own properties only:
 * the id comes from a message, and "constructor" or "toString" must not
 * reach Object.prototype.
 */
function readNow(provider: string, why: TraceTrigger): void {
  if (!Object.prototype.hasOwnProperty.call(READ_NOW, provider)) return;
  void READ_NOW[provider as ProviderId]?.(why).catch(() => undefined);
}

// Safari grants sites one at a time (see site-access.ts). When the user allows
// one, from the popup's button or from Safari's own prompt, read the providers
// that use it right away instead of waiting for the next timer.
if (SAFARI_BUILD) {
  browser.permissions.onAdded.addListener(async (added) => {
    if (!(await hasConsent())) return;
    for (const provider of providersForOrigins(added.origins ?? [])) {
      readNow(provider, 'access-granted');
    }
  });
}

browser.runtime.onStartup.addListener(async () => {
  await scheduleAlarms();
});

browser.alarms.onAlarm.addListener(async (alarm) => {
  // The heartbeat carries no user data — it only tells the Mac app we're alive.
  if (alarm.name !== BRIDGE_HEARTBEAT_ALARM && !(await hasConsent())) return;
  if (alarm.name === CLAUDE_ALARM) detach(pollClaude('alarm'));
  else if (alarm.name === MIDJOURNEY_ALARM) detach(pollMidjourney('alarm'));
  else if (alarm.name === ELEVENLABS_ALARM) detach(pollElevenLabs('alarm'));
  else if (alarm.name === GROK_ALARM) detach(pollGrok('alarm'));
  else if (alarm.name === PERPLEXITY_ALARM) detach(pollPerplexity('alarm'));
  else if (alarm.name === LEONARDO_ALARM) detach(pollLeonardo('alarm'));
  else if (alarm.name === UDIO_ALARM) detach(pollUdio('alarm'));
  else if (alarm.name === PLAN_REDETECT_ALARM) detach(redetectChatGPTPlan('alarm'));
  else if (alarm.name === CHATGPT_ALARM) detach(recomputeChatGPTSnapshot('alarm'));
  else if (alarm.name === BRIDGE_HEARTBEAT_ALARM) {
    void sendBridgeBatch('heartbeat').catch(() => undefined);
    // A window can reset with no new reading (Gemini/Suno read only while their
    // tab is open); re-evaluating each minute drops it from the badge.
    void updateBadge();
    // An open Gemini/Suno tab whose reading went stale is asked to read now,
    // and repaired if its script is cut off. Consent-gated here because the
    // heartbeat itself runs without consent.
    void probeOrCheckStale();
  }
});

/**
 * Each heartbeat: for the first 10 minutes after an install or update, look
 * again for the open page-reader tabs not found yet (Safari's tabs.query can
 * miss them at first); otherwise the stale check, which is consent-gated
 * because the heartbeat itself runs without consent.
 */
async function probeOrCheckStale(): Promise<void> {
  try {
    const probeStarted = Date.now();
    const probe = await continueInstallProbe();
    if (probe) {
      tracePageReads(probe, 'install', probeStarted);
      if (__DIAGNOSTICS__) bootLine(`install probe (heartbeat): ${describePageReads(probe)}`);
      return;
    }
    if (!(await hasConsent())) return;
    const started = Date.now();
    for (const { reads } of await checkStalePageReaders()) {
      tracePageReads(reads, 'stale-check', started);
      if (__DIAGNOSTICS__) bootLine(`stale check: ${describePageReads(reads)}`);
    }
  } catch (err) {
    reportCrash('page-reader probe or stale check', err);
  }
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  onTraceStorageChange(changes);
  // "Stop reading and delete my data" clears storage: drop the badge. (The Mac
  // was already told to forget this browser's readings — REVOKE_CONSENT below.)
  if ('consent' in changes && !isConsentGranted(changes['consent']?.newValue)) {
    // Traces waiting to be written belong to the data being deleted, and so
    // do the recent-reading fingerprints.
    resetTraceStore();
    clearRecentReadings();
    void clearBadge();
    // The page that revoked cleared these too, but an in-memory fallback for
    // storage.session lives only here.
    void clearSecrets();
    return;
  }
  // Visibility also arrives from the Mac through the bridge; a sign-in state
  // flip changes what the badge may count.
  if (
    'pinnedProvider' in changes ||
    'providerVisibility' in changes ||
    AUTH_STORAGE_KEYS.some((key) => key in changes)
  ) {
    void updateBadge();
  }
  if ('chatgptPlanOverride' in changes || 'chatgptPlanAuto' in changes) {
    detach(recomputeChatGPTSnapshot('plan-change'));
  }
});

// True only in `--diagnostics` builds (build.mjs); esbuild drops the self-test
// code from every other bundle.
declare const __DIAGNOSTICS__: boolean;

// Self-test builds also run the background's checks on their own (at start-up
// and every 3 minutes) and send the lines to the Mac's unified log. Separate
// listener: it must run without consent, which the main alarm handler gates.
if (__DIAGNOSTICS__) {
  // The self-test's read.<provider> lines run the same polls as the alarms
  // ('alarm': a rate-limit backoff is respected).
  const selfTestReads: Partial<Record<ProviderId, () => Promise<ReadOutcome>>> = {
    claude: () => pollClaude('alarm', 'self-test'),
    chatgpt: () => recomputeChatGPTSnapshot('self-test'),
    midjourney: () => pollMidjourney('alarm', 'self-test'),
    grok: () => pollGrok('alarm', 'self-test'),
    perplexity: () => pollPerplexity('alarm', 'self-test'),
    udio: () => pollUdio('alarm', 'self-test'),
    leonardo: () => pollLeonardo('alarm', 'self-test'),
    elevenlabs: () => pollElevenLabs('alarm', 'self-test'),
  };
  registerSelfTestReader((provider) => selfTestReads[provider]?.() ?? null);
  void scheduleAutoSelfTest().catch((err) => {
    console.warn('[tokenomics] could not schedule the self-test', err);
    reportCrash('scheduling the alarm', err);
  });
  void maybeRunAutoSelfTest();
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === SELF_TEST_ALARM) void maybeRunAutoSelfTest();
  });
}

browser.runtime.onMessage.addListener(
  async (message: unknown, sender: browser.Runtime.MessageSender): Promise<ExtensionResponse | undefined> => {
    const msg = message as ExtensionMessage | undefined;
    if (!msg) return undefined;

    // Before the consent gate: the self-test reports consent itself and skips
    // the sign-in calls without it. Only our own pages may ask.
    if (__DIAGNOSTICS__ && msg.kind === 'DIAGNOSTICS_RUN') {
      if (!sender.url?.startsWith(browser.runtime.getURL(''))) return undefined;
      return { kind: 'DIAGNOSTICS_RESULT', results: await collectDiagnostics(msg.phase, msg.runId) };
    }

    // Private windows are never read: a content script's message from one is
    // dropped here, before any store, trace, log line, read or Mac sync.
    if (dropPrivateMessage(sender, ownOrigin())) return { kind: 'ACK' };

    // A content script that can't tell whether its tab is private asks here
    // (content/may-read.ts). A private tab never gets this far (dropped above,
    // which it reads as private); anything not from a tab is told private too.
    if (msg.kind === 'TAB_PRIVACY_ASK') {
      return { kind: 'TAB_PRIVACY', private: sender.tab?.incognito !== false };
    }

    if (msg.kind === 'REVOKE_CONSENT') {
      // Sent by revokeConsentAndClear before it clears storage. Bounded so a
      // hung host can't hold up the user's delete; older Mac apps ignore it.
      await Promise.race([
        sendRevokeNotice().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, REVOKE_NOTICE_TIMEOUT_MS)),
      ]);
      return { kind: 'ACK' };
    }

    if (msg.kind === 'CONSENT_GRANTED') {
      startAllReaders('consent-granted');
      return { kind: 'ACK' };
    }

    // A page reader's live copy answering a liveness ping (status only): the
    // tab needs no repair. (Its repair count only decays with time; see
    // page-reader-background.ts.)
    if (msg.kind === 'PAGE_READER_PONG') {
      settlePong(pageReadWaiters, sender.tab?.id, sender.url ?? sender.tab?.url, msg);
      return { kind: 'ACK' };
    }

    // A page reader's answer to Refresh's "read now": status words only, no
    // user data, so it is matched before the consent gate.
    if (msg.kind === 'PAGE_READ_DONE') {
      // Safari may leave out the frame's URL; the tab's is the next best.
      const settled = pageReadWaiters.settle(sender.tab?.id, sender.url ?? sender.tab?.url, msg);
      if (__DIAGNOSTICS__ && settled !== 'settled') {
        const url = sender.url ? 'url' : sender.tab?.url ? 'tab url' : 'no url';
        bootLine(`rejected PAGE_READ_DONE from tab ${sender.tab?.id ?? '?'}: ${settled} (${url})`);
      }
      return { kind: 'ACK' };
    }

    // Self-test builds: each page-reader copy says when it starts, takes a
    // page over or retires (page-copy.ts), so copies per tab can be counted.
    if (msg.kind === 'PAGE_READER_STATUS') {
      // Nothing about a private window goes in the log, not even that it has a
      // tab. Deliberate backstop: private tabs are already dropped at the top.
      if (__DIAGNOSTICS__ && sender.tab?.incognito !== true) {
        const copy = /^[a-z0-9]{1,24}$/.test(msg.copy) ? msg.copy : 'invalid';
        const status = ['started', 'took over', 'retired'].includes(msg.status) ? msg.status : 'invalid';
        bootLine(`page reader copy ${msg.site === 'suno' ? 'suno' : 'gemini'} ${copy} in tab ${sender.tab?.id ?? '?'}: ${status}`);
      }
      return { kind: 'ACK' };
    }

    // Self-test builds: say a page reader's reading arrived (never its values).
    // The private-tab check is a deliberate backstop to the drop at the top.
    const fromPrivateTab = sender?.tab?.incognito === true;
    const received = (outcome: string) => {
      if (!fromPrivateTab) bootLine(`received ${msg.kind} from tab ${sender.tab?.id ?? '?'}; ${outcome}`);
    };

    // Before consent, drop anything that carries user data (tokens, usage).
    // CHATGPT_SET_PLAN is a plain user preference from the options page.
    if (msg.kind !== 'CHATGPT_SET_PLAN' && !(await hasConsent())) {
      if (msg.kind === 'GEMINI_USAGE' || msg.kind === 'SUNO_BILLING') {
        if (!fromPrivateTab) startTrace(msg.kind === 'GEMINI_USAGE' ? 'geminiConsumer' : 'suno', 'page').step('consent', 'no-consent').end();
        if (__DIAGNOSTICS__) received('dropped: no consent');
      }
      return { kind: 'ACK' };
    }

    if (msg.kind === 'GEMINI_USAGE') {
      if (__DIAGNOSTICS__) logGeminiShape(msg.shape);
      // From a live content script: the site needs no one-shot cadence any more.
      if (await storeGeminiReading(msg.snapshot, sender.tab, received)) await clearOneShotSite('https://gemini.google.com/*').catch(() => undefined);
      return { kind: 'ACK' };
    }

    if (msg.kind === 'API_KEY_SAVE') return saveApiKey(msg.provider, msg.key);
    if (msg.kind === 'API_KEY_STATUS') {
      // Decrypted here, not in the page (see getApiKey): a key that no longer
      // decrypts shows as "not saved", so the user is asked for it again.
      const removed = await getApiKeyRemoved(msg.provider);
      return {
        kind: 'API_KEY_STATUS',
        saved: (await getApiKey(msg.provider)) !== null,
        removed,
        canStoreNow: removed === 'safari-update' && (await canStoreApiKeyNow()),
      };
    }
    if (msg.kind === 'API_KEY_REMOVE') {
      await removeApiKey(msg.provider);
      await updateBadge();
      return { kind: 'ACK' };
    }

    if (msg.kind === 'SUNO_BILLING') {
      if (await storeSunoReading(msg.billing, sender.tab, received)) await clearOneShotSite('https://suno.com/*').catch(() => undefined);
      return { kind: 'ACK' };
    }

    if (__SAFARI_BUILD__ && msg.kind === 'SITE_OPENED') {
      // Safari reads cookie sites only through their open tab; one just
      // loaded or came back into view. 'activity' respects a rate-limit backoff.
      // A private window's tab is never read through (tab-fetch.ts), so it
      // doesn't start a read either (deliberate backstop: such a message is
      // already dropped at the top).
      if (sender.tab?.incognito) return { kind: 'ACK' };
      readNow(msg.provider, 'site-opened');
      return { kind: 'ACK' };
    }

    if (msg.kind === 'SITE_ACTIVITY') {
      // The content script already waited (5 s / 30 s / 90 s after the send), so
      // refresh now — unless the site is rate-limiting us ('activity' respects backoff).
      readNow(msg.provider, 'activity');
      return { kind: 'ACK' };
    }

    if (msg.kind === 'ELEVENLABS_TOKEN') {
      // With an API key set we never keep the site's token.
      if (await getApiKey('elevenlabs')) return { kind: 'ACK' };
      // Firebase token from the elevenlabs-grab content script. Cache it and
      // immediately trigger a usage poll with the fresh token.
      await setElevenLabsFirebaseToken(msg.token);
      console.log('[tokenomics] elevenlabs firebase token received — triggering poll');
      detach(pollElevenLabs('manual', 'token-captured'));
      return { kind: 'ACK' };
    }

    if (msg.kind === 'LEONARDO_TOKEN') {
      if (await getApiKey('leonardo')) return { kind: 'ACK' };
      // Cognito credentials from the leonardo-grab content script. Cache and poll.
      await setLeonardoCredentials(msg.idToken, msg.userSub);
      console.log('[tokenomics] leonardo cognito token received — triggering poll');
      detach(pollLeonardo('manual', 'token-captured'));
      return { kind: 'ACK' };
    }

    if (msg.kind === 'CHATGPT_MESSAGE') {
      await recordChatGPTMessage(msg.model, msg.ts);
      return { kind: 'ACK' };
    }

    if (msg.kind === 'CHATGPT_SET_PLAN') {
      if (msg.plan === 'auto') {
        await setChatGPTPlanOverride(null);
        await redetectChatGPTPlan('manual', 'plan-change');
      } else {
        await setChatGPTPlanOverride(msg.plan);
      }
      await recomputeChatGPTSnapshot('plan-change');
      return { kind: 'ACK' };
    }

    // The popup closes too soon to run the bridge's debounced send itself.
    if (msg.kind === 'ORDER_CHANGED') {
      scheduleBridgeSend('settings');
      return { kind: 'ACK' };
    }

    if (msg.kind === 'SYNC_NOW') {
      void sendBridgeBatch('settings', 'popup-open').catch(() => undefined);
      return { kind: 'ACK' };
    }

    if (msg.kind === 'REFRESH_REQUESTED') {
      // Refresh also forces a sync with the Mac (the manual fallback).
      void sendBridgeBatch('settings', 'refresh').catch(() => undefined);
      // geminiConsumer and suno read inside their own tabs: ask those tabs to
      // read now. Bounded and never rejects; not counted in `failed`, since a
      // closed or sleeping tab isn't a failed read.
      const pageReadsStarted = Date.now();
      const pageReads = askPageReadersToReadNow(browser.tabs, pageReadWaiters, repairOptions()).then((r) => {
        tracePageReads(r, 'refresh', pageReadsStarted);
        if (r.asked > 0) console.log(`[tokenomics] page readers: ${r.answered} of ${r.asked} tab(s) answered`);
        if (__DIAGNOSTICS__) bootLine(`refresh page reads: ${describePageReads(r)}`);
      });
      const [claudeBackoff, mjBackoff, elBackoff, grokBackoff, pxBackoff, leoBackoff, udioBackoff] =
        await Promise.all([
          getBackoff(),
          getMidjourneyBackoff(),
          getElevenLabsBackoff(),
          getGrokBackoff(),
          getPerplexityBackoff(),
          getLeonardoBackoff(),
          getUdioBackoff(),
        ]);
      // Report the earliest active backoff expiry to the caller.
      const now = Date.now();
      const activeBackoffs = [claudeBackoff, mjBackoff, elBackoff, grokBackoff, pxBackoff, leoBackoff, udioBackoff]
        .filter((b): b is NonNullable<typeof b> => b !== null && now < b.until)
        .map((b) => b.until);
      if (activeBackoffs.length === 7) {
        // All seven pollable web providers are backed off — surface the soonest expiry.
        await pageReads;
        return { kind: 'REFRESH_BACKOFF', until: Math.min(...activeBackoffs) };
      }
      // allSettled: one failing reader must not end the refresh (and stop the
      // spinner) while the others are still running, and the popup needs to
      // know which ones failed.
      const readers: [ProviderId, () => Promise<unknown>][] = [
        ['claude', () => pollClaude('manual')],
        ['midjourney', () => pollMidjourney('manual')],
        ['elevenlabs', () => pollElevenLabs('manual')],
        ['grok', () => pollGrok('manual')],
        ['perplexity', () => pollPerplexity('manual')],
        ['leonardo', () => pollLeonardo('manual')],
        ['udio', () => pollUdio('manual')],
        ['chatgpt', async () => {
          await redetectChatGPTPlan('manual');
          await recomputeChatGPTSnapshot('refresh');
        }],
      ];
      const [results] = await Promise.all([Promise.allSettled(readers.map(([, read]) => read())), pageReads]);
      const failed = readers.filter((_, i) => results[i]?.status === 'rejected').map(([id]) => id);
      // leonardo re-fetches from cached creds (skips silently if none yet).
      return { kind: 'REFRESH_COMPLETE', ...(failed.length > 0 ? { failed } : {}) };
    }

    return undefined;
  },
);

async function scheduleAlarms(): Promise<void> {
  await Promise.all([
    browser.alarms.create(CLAUDE_ALARM, { periodInMinutes: POLL_PERIOD_MIN }),
    browser.alarms.create(MIDJOURNEY_ALARM, { periodInMinutes: MIDJOURNEY_POLL_PERIOD_MIN }),
    browser.alarms.create(ELEVENLABS_ALARM, { periodInMinutes: ELEVENLABS_POLL_PERIOD_MIN }),
    browser.alarms.create(GROK_ALARM, { periodInMinutes: GROK_POLL_PERIOD_MIN }),
    browser.alarms.create(PERPLEXITY_ALARM, { periodInMinutes: PERPLEXITY_POLL_PERIOD_MIN }),
    browser.alarms.create(LEONARDO_ALARM, { periodInMinutes: LEONARDO_POLL_PERIOD_MIN }),
    browser.alarms.create(UDIO_ALARM, { periodInMinutes: UDIO_POLL_PERIOD_MIN }),
    browser.alarms.create(PLAN_REDETECT_ALARM, { periodInMinutes: PLAN_REDETECT_PERIOD_MIN }),
    browser.alarms.create(CHATGPT_ALARM, { periodInMinutes: CHATGPT_POLL_PERIOD_MIN }),
    browser.alarms.create(BRIDGE_HEARTBEAT_ALARM, { periodInMinutes: 1 }),
  ]);
}

// ── Claude poll ─────────────────────────────────────────────

export function pollClaude(trigger: PollTrigger, why: TraceTrigger = TRACE_TRIGGER[trigger]): Promise<ReadOutcome> {
  return withTrace('claude', why, (t) => readClaude(trigger, t));
}

async function readClaude(trigger: PollTrigger, t: TraceRecorder): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await consentGate(t))) return 'no-consent';
  const existing = await getBackoff();
  if (backoffGate(t, skipForBackoff(trigger, existing, Date.now()))) {
    console.log(`[tokenomics] skipping claude ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const access = await accessOrNote('claude', t);
  if (!access.ok) return access.state;

  try {
    const snapshot = await fetchClaudeUsage(access.siteFetch);
    traceReadOk(t);
    await setClaudeSnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setClaudeAuth('authenticated');
    await setBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] claude poll ok (${trigger})`);
    await clearSiteTabState('claude');
    traceStored(t);
    return 'fresh';
  } catch (err) {
    traceReadError(t, err, { isAuth: (e) => e instanceof AuthError, isRateLimit: (e) => e instanceof RateLimitError });
    if (err instanceof AuthError) {
      await setClaudeAuth('unauthenticated');
      await updateBadge();
      console.log('[tokenomics] claude not signed in');
      await clearSiteTabState('claude');
      return 'signed-out';
    } else if (err instanceof RateLimitError) {
      const next = nextBackoff(existing);
      await setBackoff(next);
      console.warn('[tokenomics] claude rate limited until', new Date(next.until));
      throw err;
    } else {
      console.error('[tokenomics] claude poll failed', err);
      throw err;
    }
  }
}

/**
 * Start a read without waiting for it. The readers log their own failures and
 * rethrow (Refresh needs to know which ones failed), so a caller that doesn't
 * wait drops the error here instead of leaving an unhandled rejection.
 */
function detach(read: Promise<unknown>): void {
  read.catch(() => undefined);
}

/**
 * The transport for a cookie reader (site-transport.ts). With no usable tab
 * (Safari only) the state is remembered for the popup and the reader is
 * skipped, so the last reading stays and nothing is marked signed out.
 */
async function accessOrNote(provider: TabReadProvider, t: TraceRecorder): Promise<SiteAccess> {
  const access = await tracedAccess(provider, t);
  if (!access.ok) {
    await noteSiteTabState(provider, access.state);
    console.log(`[tokenomics] ${provider}: ${access.state === 'no-tab' ? 'no tab open' : 'tab needs a reload'}, keeping the last reading`);
  }
  return access;
}

/** This extension's own pages' origin ('' when the API can't say). */
function ownOrigin(): string {
  try {
    return browser.runtime.getURL('');
  } catch {
    return '';
  }
}

// ── Read traces ─────────────────────────────────────────────

/**
 * Ends a page reader's reading trace, unless a "read now" is waiting on its
 * tab: then the reading is that read's answer, and its steps go into the
 * read-now trace instead (one read, one trace).
 */
type ReadingTab = { id?: number; incognito?: boolean } | undefined;

// A one-shot read (one-shot.ts) stores through the same paths as a relayed
// reading; its steps belong to the "read now" that ran it.
registerOneShotStores({
  // The tab's privacy flag rides along, so endPageReading's backstop sees it.
  gemini: (snapshot, tab) =>
    storeGeminiReading(snapshot, tab, (o) => bootLine(`one-shot GEMINI_USAGE from tab ${tab.id}; ${o}`), true),
  suno: (billing, tab) => storeSunoReading(billing, tab, (o) => bootLine(`one-shot SUNO_BILLING from tab ${tab.id}; ${o}`), true),
  probe: __DIAGNOSTICS__ ? probeSilentTab : undefined,
  onGeminiWindows: __DIAGNOSTICS__ ? (entries, unknown) => bootLine(geminiWindowsLine(entries, unknown)) : undefined,
});

/** Self-test builds: last fingerprint per unknown window type, in memory only (this background's life). */
const unknownWindowsSeen = new Map<number, string>();

/** `gemini windows: types [..], reset [..], lengths [..]; type 6: util zero, …, first`. */
function geminiWindowsLine(
  entries: readonly { periodType: number; resetSec?: number; hasReset?: boolean; length: number }[],
  unknown: readonly Partial<UnknownWindowFact>[],
): string {
  const facts = describeUnknownWindows(unknown, unknownWindowsSeen);
  return `gemini windows: ${describeWindowShape(entries)}${facts ? `; ${facts}` : ''}`;
}

/** Self-test builds: the windows' shape a content script sent along (status words and types only). */
function logGeminiShape(shape: unknown): void {
  const s = (shape ?? {}) as { windows?: unknown; unknown?: unknown };
  if (!Array.isArray(s.windows)) return;
  const entries = s.windows.slice(0, 8).map((e) => {
    const w = (e ?? {}) as { periodType?: unknown; hasReset?: unknown; length?: unknown };
    return {
      periodType: typeof w.periodType === 'number' ? w.periodType : -1,
      hasReset: w.hasReset === true,
      length: typeof w.length === 'number' ? w.length : -1,
    };
  });
  const unknown = Array.isArray(s.unknown) ? (s.unknown as Partial<UnknownWindowFact>[]) : [];
  bootLine(geminiWindowsLine(entries, unknown));
}

/** Self-test builds: what a script run now sees in a silent tab (diagnostics/orphan-probe.ts). */
async function probeSilentTab(tabId: number): Promise<void> {
  try {
    const results = await withTimeout('orphan probe', 2_000, () =>
      browser.scripting.executeScript({ target: { tabId }, func: orphanProbeInPage }),
    );
    bootLine(`orphan probe tab ${tabId}: ${describeOrphanProbe(results[0]?.result)}`);
  } catch (err) {
    bootLine(`orphan probe tab ${tabId}: could not run (${describeError(err)})`);
  }
}
type ReadingLog = (outcome: string) => void;

/**
 * Stores a Gemini app reading from its page (relayed by the content script,
 * or brought back by a one-shot read): once per reading, traced, synced to
 * the Mac. `forReadNow`: the reading answers a "read now", so its steps go
 * into that trace. Returns whether it was stored.
 */
async function storeGeminiReading(snapshot: ProviderUsageSnapshot, tab: ReadingTab, log: ReadingLog, forReadNow = false): Promise<boolean> {
  // Its numbers come from a page: nothing implausible reaches storage or the Mac.
  if (!isPlausibleGeminiSnapshot(snapshot, Date.now())) {
    if (!(tab?.incognito === true)) startTrace('geminiConsumer', 'page').step('consent', 'ok').step('parse', 'bad-shape').end();
    if (__DIAGNOSTICS__) log('dropped: implausible numbers');
    return false;
  }
  // Two copies of the page's scripts (possible in Safari) send the same
  // reading within moments: store it once.
  if (isDuplicateReading(`gemini:${tab?.id}`, snapshot)) {
    if (__DIAGNOSTICS__) log('duplicate, not stored again');
    return false;
  }
  // Snapshot was parsed in the page (or here, for a one-shot read).
  const t = startTrace('geminiConsumer', 'page').step('consent', 'ok');
  try {
    try {
      await setGeminiConsumerSnapshot(snapshot);
    } catch (err) {
      t.step('store', 'store-failed');
      if (__DIAGNOSTICS__) log(`store failed: ${describeError(err)}`);
      throw err;
    }
    rememberReading(`gemini:${tab?.id}`, snapshot);
    if (__DIAGNOSTICS__) log('stored');
    scheduleBridgeSend('snapshot');
    traceStored(t);
  } finally {
    endPageReading(t, 'gemini', tab, forReadNow);
  }
  await updateBadge();
  console.log('[tokenomics] gemini consumer snapshot received');
  return true;
}

/**
 * Stores Suno billing numbers fetched in its page (by the content script, or
 * a one-shot read). The API sends no reset date, so learn it from the refill.
 * Returns whether a reading was stored (false: a duplicate, or no numbers).
 */
async function storeSunoReading(billing: SunoBilling, tab: ReadingTab, log: ReadingLog, forReadNow = false): Promise<boolean> {
  if (isDuplicateReading(`suno:${tab?.id}`, billing)) {
    if (__DIAGNOSTICS__) log('duplicate, not stored again');
    return false;
  }
  const t = startTrace('suno', 'page').step('consent', 'ok');
  let snapshot: ProviderUsageSnapshot;
  try {
    if (!hasSunoBillingNumbers(billing)) {
      t.step('parse', 'bad-shape').step('store', 'skipped').step('sync', 'skipped');
      if (__DIAGNOSTICS__) log('dropped: no credit numbers');
      console.warn('[tokenomics] suno billing had no credit numbers; keeping the last reading');
      return false;
    }
    t.step('parse', 'ok');
    const now = Date.now();
    const poll = sunoRenewalPoll(billing, now);
    snapshot = mapSunoSnapshot(billing, now);
    try {
      if (poll) {
        const renewal = trackRenewal(await getRenewal('suno'), poll.balance, poll.purchased, now, SUNO_DAILY_CREDITS);
        await setRenewal('suno', renewal);
        snapshot = applyRenewal(poll, renewal, now);
      }
      await setSunoSnapshot(snapshot);
    } catch (err) {
      t.step('store', 'store-failed');
      if (__DIAGNOSTICS__) log(`store failed: ${describeError(err)}`);
      throw err;
    }
    rememberReading(`suno:${tab?.id}`, billing);
    if (__DIAGNOSTICS__) log('stored');
    scheduleBridgeSend('snapshot');
    traceStored(t);
  } finally {
    endPageReading(t, 'suno', tab, forReadNow);
  }
  await updateBadge();
  console.log('[tokenomics] suno snapshot received');
  return true;
}

function endPageReading(t: TraceRecorder, site: 'gemini' | 'suno', tab: ReadingTab, forReadNow = false): void {
  // A private window's reading leaves no trace (no step, count or log line
  // says it was there). Deliberate backstop to the drop at the top.
  if (tab?.incognito === true) {
    t.discard();
    return;
  }
  const tabId = tab?.id;
  if (typeof tabId === 'number' && (forReadNow || pageReadWaiters.waitingOn(tabId))) {
    holdForReadNow(site, tabId, t.steps());
    t.discard();
    return;
  }
  t.end();
}

const TRACE_TRIGGER: Record<PollTrigger, TraceTrigger> = {
  install: 'install',
  alarm: 'alarm',
  manual: 'refresh',
  activity: 'activity',
};

/** The consent gate, recorded. False: stop. */
async function consentGate(t: TraceRecorder): Promise<boolean> {
  const granted = await hasConsent();
  t.step('consent', granted ? 'ok' : 'no-consent');
  return granted;
}

/** The backoff gate, recorded. True: skip this read. */
function backoffGate(t: TraceRecorder, skip: boolean): boolean {
  t.step('backoff', skip ? 'backoff' : 'ok');
  return skip;
}

/** siteAccessFor, with the tab it found (Safari) recorded. Chrome and Edge have no tab step. */
async function tracedAccess(provider: TabReadProvider, t: TraceRecorder): Promise<SiteAccess> {
  let access: SiteAccess;
  try {
    access = await siteAccessFor(provider);
  } catch (err) {
    if (__SAFARI_BUILD__) t.step('tab', 'inject-failed', lastTabTrace(provider)?.tabs);
    throw err;
  }
  if (__SAFARI_BUILD__) {
    const result = access.ok ? 'ok' : access.state === 'no-tab' ? 'no-tab' : 'tab-not-ready';
    t.step('tab', result, lastTabTrace(provider)?.tabs);
  }
  return access.ok ? { ok: true, siteFetch: tracedFetch(t, access.siteFetch, { optional: OPTIONAL_ENDPOINTS[provider] }) } : access;
}

/**
 * Ends a read's trace. Safari: a failed read also says whether the
 * provider's sites are granted (Safari grants them one by one), which no
 * request error can tell apart. Never throws.
 */
async function endTrace(t: TraceRecorder, provider: ProviderId): Promise<void> {
  try {
    // Only for a real failure, or no usable tab (which a missing grant can
    // cause). Not for a skipped read (consent, backoff) or a tolerated 403.
    const noTab = t.steps().some((s) => s.step === 'tab' && (s.result === 'no-tab' || s.result === 'tab-not-ready'));
    if (__SAFARI_BUILD__ && (t.hasFailure() || noTab)) {
      const missing = await missingOrigins(provider, browser.permissions);
      t.step('access', missing.length > 0 ? 'no-access' : 'ok', missing.length > 0 ? missing.length : undefined);
    }
  } catch {
    // The permission check is extra detail only.
  } finally {
    t.end();
  }
}

/** Runs one read with its trace, ending the trace however the read ends. */
async function withTrace<T>(provider: ProviderId, why: TraceTrigger, read: (t: TraceRecorder) => Promise<T>): Promise<T> {
  const t = startTrace(provider, why);
  try {
    return await read(t);
  } catch (err) {
    // Thrown where the reader didn't record why (before its own try, or
    // after its steps all said ok): the trace must not end as a success.
    if (!t.hasFailure()) {
      if (t.last()?.step === 'parse') t.step('store', 'store-failed');
      else t.step('read', 'error');
    }
    t.outcome(false);
    throw err;
  } finally {
    await endTrace(t, provider);
  }
}

function nextBackoff(prev: { nextDelayMs: number } | null) {
  const delay = prev?.nextDelayMs ?? BACKOFF_INITIAL_MS;
  return {
    until: Date.now() + delay,
    nextDelayMs: Math.min(delay * 2, BACKOFF_MAX_MS),
  };
}

// ── Midjourney poll ─────────────────────────────────────────

export function pollMidjourney(trigger: PollTrigger, why: TraceTrigger = TRACE_TRIGGER[trigger]): Promise<ReadOutcome> {
  return withTrace('midjourney', why, (t) => readMidjourney(trigger, t));
}

async function readMidjourney(trigger: PollTrigger, t: TraceRecorder): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await consentGate(t))) return 'no-consent';
  const existing = await getMidjourneyBackoff();
  if (backoffGate(t, skipForBackoff(trigger, existing, Date.now()))) {
    console.log(`[tokenomics] skipping midjourney ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const access = await accessOrNote('midjourney', t);
  if (!access.ok) return access.state;

  try {
    const snapshot = await fetchMidjourneyUsage(access.siteFetch);
    traceReadOk(t);
    await setMidjourneySnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setMidjourneyAuth('authenticated');
    await setMidjourneyBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] midjourney poll ok (${trigger})`);
    await clearSiteTabState('midjourney');
    traceStored(t);
    return 'fresh';
  } catch (err) {
    traceReadError(t, err, { isAuth: (e) => e instanceof MJAuthError, isRateLimit: (e) => e instanceof MJRateLimitError });
    if (err instanceof MJAuthError) {
      await setMidjourneyAuth('unauthenticated');
      await updateBadge();
      console.log('[tokenomics] midjourney not signed in');
      await clearSiteTabState('midjourney');
      return 'signed-out';
    } else if (err instanceof MJRateLimitError) {
      const next = nextBackoff(existing);
      await setMidjourneyBackoff(next);
      console.warn('[tokenomics] midjourney rate limited until', new Date(next.until));
      throw err;
    } else {
      console.error('[tokenomics] midjourney poll failed', err);
      throw err;
    }
  }
}

// ── ElevenLabs poll ─────────────────────────────────────────

/**
 * Poll ElevenLabs subscription usage via Firebase Bearer token auth.
 *
 * The token is cached by the SW after the elevenlabs-grab content script
 * delivers it via ELEVENLABS_TOKEN message. If no token is cached yet, the
 * poll is skipped (the content script will deliver one when the user visits
 * elevenlabs.io).
 */
export function pollElevenLabs(trigger: PollTrigger, why: TraceTrigger = TRACE_TRIGGER[trigger]): Promise<ReadOutcome> {
  return withTrace('elevenlabs', why, (t) => readElevenLabs(trigger, t));
}

/** The API-key lookup, recorded: `ok (api-key)`, `skipped` (none saved) or `key-store-error`. */
async function tracedApiKey(provider: ApiKeyProvider, t: TraceRecorder): Promise<string | null> {
  try {
    const { key, state } = await lookupApiKey(provider);
    t.step('key', state === 'ok' ? 'ok' : state === 'none' ? 'skipped' : 'key-store-error', state === 'ok' ? 'api-key' : undefined);
    return key;
  } catch (err) {
    t.step('key', 'key-store-error');
    throw err;
  }
}

async function readElevenLabs(trigger: PollTrigger, t: TraceRecorder): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await consentGate(t))) return 'no-consent';
  const existing = await getElevenLabsBackoff();
  if (backoffGate(t, skipForBackoff(trigger, existing, Date.now()))) {
    console.log(`[tokenomics] skipping elevenlabs ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const apiKey = await tracedApiKey('elevenlabs', t);
  const firebaseToken = apiKey ? null : await getElevenLabsFirebaseToken();
  if (!apiKey) t.step('credentials', firebaseToken ? 'ok' : 'no-credentials', firebaseToken ? 'site-token' : undefined);
  if (!apiKey && !firebaseToken) {
    // No token yet — the content script hasn't run (user hasn't visited elevenlabs.io).
    console.log('[tokenomics] elevenlabs: no firebase token cached yet, skipping poll');
    return 'no-credentials';
  }

  try {
    const snapshot = await fetchElevenLabsUsage(
      apiKey ? { kind: 'apiKey', key: apiKey } : { kind: 'bearer', token: firebaseToken ?? '' },
      tracedFetch(t, directFetch),
    );
    traceReadOk(t);
    await setElevenLabsSnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setElevenLabsAuth('authenticated');
    await setElevenLabsBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] elevenlabs poll ok (${trigger})`);
    traceStored(t);
    return 'fresh';
  } catch (err) {
    traceReadError(t, err, {
      isAuth: (e) => e instanceof ELAuthError,
      isRateLimit: (e) => e instanceof ELRateLimitError,
      usingApiKey: apiKey !== null,
    });
    if (err instanceof ELAuthError) {
      // The captured site token lives ~1 h; once refused it never works again.
      // Drop it (the next elevenlabs.io visit captures a fresh one) instead of
      // re-sending it every 10 minutes. A pasted API key is the user's to remove.
      if (!apiKey) await clearElevenLabsFirebaseToken();
      await setElevenLabsAuth('unauthenticated');
      await updateBadge();
      console.log('[tokenomics] elevenlabs not signed in');
      return 'signed-out';
    } else if (err instanceof ELRateLimitError) {
      const next = nextBackoff(existing);
      await setElevenLabsBackoff(next);
      console.warn('[tokenomics] elevenlabs rate limited until', new Date(next.until));
      throw err;
    } else {
      console.error('[tokenomics] elevenlabs poll failed', err);
      throw err;
    }
  }
}

// ── Grok poll ───────────────────────────────────────────────

export function pollGrok(trigger: PollTrigger, why: TraceTrigger = TRACE_TRIGGER[trigger]): Promise<ReadOutcome> {
  return withTrace('grok', why, (t) => readGrok(trigger, t));
}

async function readGrok(trigger: PollTrigger, t: TraceRecorder): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await consentGate(t))) return 'no-consent';
  const existing = await getGrokBackoff();
  if (backoffGate(t, skipForBackoff(trigger, existing, Date.now()))) {
    console.log(`[tokenomics] skipping grok ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const access = await accessOrNote('grok', t);
  if (!access.ok) return access.state;

  try {
    const { snapshot, plan } = await fetchGrokUsage(await getPlanCache<GrokPlanInfo>('grok'), access.siteFetch);
    traceReadOk(t);
    if (plan) await setPlanCache('grok', plan);
    await setGrokSnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setGrokAuth('authenticated');
    await setGrokBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] grok poll ok (${trigger})`);
    await clearSiteTabState('grok');
    traceStored(t);
    return 'fresh';
  } catch (err) {
    traceReadError(t, err, { isAuth: (e) => e instanceof GrokAuthError, isRateLimit: (e) => e instanceof GrokRateLimitError });
    if (err instanceof GrokAuthError) {
      await setGrokAuth('unauthenticated');
      await updateBadge();
      console.log('[tokenomics] grok not signed in');
      await clearSiteTabState('grok');
      return 'signed-out';
    } else if (err instanceof GrokRateLimitError) {
      const next = nextBackoff(existing);
      await setGrokBackoff(next);
      console.warn('[tokenomics] grok rate limited until', new Date(next.until));
      throw err;
    } else {
      console.error('[tokenomics] grok poll failed', err);
      throw err;
    }
  }
}

// ── Perplexity poll ─────────────────────────────────────────

export function pollPerplexity(trigger: PollTrigger, why: TraceTrigger = TRACE_TRIGGER[trigger]): Promise<ReadOutcome> {
  return withTrace('perplexity', why, (t) => readPerplexity(trigger, t));
}

async function readPerplexity(trigger: PollTrigger, t: TraceRecorder): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await consentGate(t))) return 'no-consent';
  const existing = await getPerplexityBackoff();
  if (backoffGate(t, skipForBackoff(trigger, existing, Date.now()))) {
    console.log(`[tokenomics] skipping perplexity ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const access = await accessOrNote('perplexity', t);
  if (!access.ok) return access.state;

  try {
    const priorCaps = await getPerplexityCaps();
    const { snapshot, caps, plan } = await fetchPerplexityUsage(
      priorCaps,
      await getPlanCache<PerplexityPlan>('perplexity'),
      access.siteFetch,
    );
    traceReadOk(t);
    await setPlanCache('perplexity', plan);
    await setPerplexityCaps(caps);
    await setPerplexitySnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setPerplexityAuth('authenticated');
    await setPerplexityBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] perplexity poll ok (${trigger})`);
    await clearSiteTabState('perplexity');
    traceStored(t);
    return 'fresh';
  } catch (err) {
    traceReadError(t, err, { isAuth: (e) => e instanceof PxAuthError, isRateLimit: (e) => e instanceof PxRateLimitError });
    if (err instanceof PxAuthError) {
      await setPerplexityAuth('unauthenticated');
      await updateBadge();
      console.log('[tokenomics] perplexity not signed in');
      await clearSiteTabState('perplexity');
      return 'signed-out';
    } else if (err instanceof PxRateLimitError) {
      const next = nextBackoff(existing);
      await setPerplexityBackoff(next);
      console.warn('[tokenomics] perplexity rate limited until', new Date(next.until));
      throw err;
    } else {
      console.error('[tokenomics] perplexity poll failed', err);
      throw err;
    }
  }
}

// ── Udio poll ───────────────────────────────────────────────

export function pollUdio(trigger: PollTrigger, why: TraceTrigger = TRACE_TRIGGER[trigger]): Promise<ReadOutcome> {
  return withTrace('udio', why, (t) => readUdio(trigger, t));
}

async function readUdio(trigger: PollTrigger, t: TraceRecorder): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await consentGate(t))) return 'no-consent';
  const existing = await getUdioBackoff();
  if (backoffGate(t, skipForBackoff(trigger, existing, Date.now()))) {
    console.log(`[tokenomics] skipping udio ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const access = await accessOrNote('udio', t);
  if (!access.ok) return access.state;

  try {
    const stored = await browser.storage.local.get('udioPool');
    const { snapshot, pool } = await fetchUdioUsage((stored.udioPool as MonthlyPool | undefined) ?? null, access.siteFetch);
    traceReadOk(t);
    await setProviderData({ udioPool: pool });
    await setUdioSnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setUdioAuth('authenticated');
    await setUdioBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] udio poll ok (${trigger})`);
    await clearSiteTabState('udio');
    traceStored(t);
    return 'fresh';
  } catch (err) {
    traceReadError(t, err, { isAuth: (e) => e instanceof UdioAuthError, isRateLimit: (e) => e instanceof UdioRateLimitError });
    if (err instanceof UdioAuthError) {
      await setUdioAuth('unauthenticated');
      await updateBadge();
      console.log('[tokenomics] udio not signed in');
      await clearSiteTabState('udio');
      return 'signed-out';
    } else if (err instanceof UdioRateLimitError) {
      const next = nextBackoff(existing);
      await setUdioBackoff(next);
      console.warn('[tokenomics] udio rate limited until', new Date(next.until));
      throw err;
    } else {
      console.error('[tokenomics] udio poll failed', err);
      throw err;
    }
  }
}

// ── Leonardo poll ───────────────────────────────────────────

/**
 * Poll Leonardo token balance via Cognito Bearer token + GraphQL.
 *
 * The token is cached by the SW after the leonardo-grab content script
 * delivers it via LEONARDO_TOKEN message. If no credentials are cached yet,
 * the poll is skipped.
 */
export function pollLeonardo(trigger: PollTrigger, why: TraceTrigger = TRACE_TRIGGER[trigger]): Promise<ReadOutcome> {
  return withTrace('leonardo', why, (t) => readLeonardo(trigger, t));
}

async function readLeonardo(trigger: PollTrigger, t: TraceRecorder): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await consentGate(t))) return 'no-consent';
  const existing = await getLeonardoBackoff();
  if (backoffGate(t, skipForBackoff(trigger, existing, Date.now()))) {
    console.log(`[tokenomics] skipping leonardo ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const apiKey = await tracedApiKey('leonardo', t);
  // Session endpoint first (fresh token; in Safari read through an open
  // app.leonardo.ai tab, see site-transport.ts); credentials captured by the
  // content script are the fallback. The balance itself is read from the
  // background with that token, so a captured one still reads with no tab.
  // A tab that didn't answer (Safari) still leaves the captured credentials.
  let accessError: unknown = null;
  const access = apiKey
    ? null
    : await tracedAccess('leonardo', t).catch((err: unknown) => {
        accessError = err;
        return null;
      });
  const sessionCreds = access?.ok ? await fetchLeonardoSessionCredentials(access.siteFetch) : null;
  const capturedCreds = apiKey || sessionCreds ? null : await getLeonardoCredentials();
  const creds = sessionCreds ?? capturedCreds;
  if (!apiKey) t.step('credentials', creds ? 'ok' : 'no-credentials', sessionCreds ? 'session' : capturedCreds ? 'captured' : undefined);
  if (!apiKey && !creds) {
    if (accessError) {
      console.error('[tokenomics] leonardo poll failed', accessError);
      throw accessError;
    }
    if (access && !access.ok) {
      await noteSiteTabState('leonardo', access.state);
      return access.state;
    }
    // The tab answered but has no session: no longer waiting for the tab, so
    // the popup must not keep saying to open leonardo.ai.
    if (access?.ok) await clearSiteTabState('leonardo');
    console.log('[tokenomics] leonardo: not signed in or no credentials yet, skipping poll');
    return 'no-credentials';
  }

  try {
    const fetchFn = tracedFetch(t, directFetch);
    const poll = apiKey
      ? await fetchLeonardoUsageWithApiKey(apiKey, fetchFn)
      : await fetchLeonardoUsage(creds?.idToken ?? '', creds?.userSub ?? '', fetchFn);
    traceReadOk(t);
    const now = Date.now();
    const renewal = trackRenewal(await getRenewal('leonardo'), poll.balance, poll.purchased, now, LEONARDO_DAILY_TOKENS);
    await setRenewal('leonardo', renewal);
    const snapshot = applyRenewal(poll, renewal, now);
    await setLeonardoSnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setLeonardoAuth('authenticated');
    await setLeonardoBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] leonardo poll ok (${trigger})`);
    if (access?.ok) await clearSiteTabState('leonardo');
    traceStored(t);
    return 'fresh';
  } catch (err) {
    traceReadError(t, err, {
      isAuth: (e) => e instanceof LeoAuthError,
      isRateLimit: (e) => e instanceof LeoRateLimitError,
      usingApiKey: apiKey !== null,
    });
    if (err instanceof LeoAuthError) {
      // Refused captured credentials never recover; drop them rather than retry forever.
      if (capturedCreds) await clearLeonardoCredentials();
      await setLeonardoAuth('unauthenticated');
      await updateBadge();
      console.log('[tokenomics] leonardo not signed in');
      return 'signed-out';
    } else if (err instanceof LeoRateLimitError) {
      const next = nextBackoff(existing);
      await setLeonardoBackoff(next);
      console.warn('[tokenomics] leonardo rate limited until', new Date(next.until));
      throw err;
    } else {
      console.error('[tokenomics] leonardo poll failed', err);
      throw err;
    }
  }
}

// ── API keys (options page) ─────────────────────────────────

/**
 * A rejected key gets the provider's own key-specific advice; anything else
 * (network, rate limit, unexpected response) is internal detail the user can't
 * act on, so it stays in the console.
 */
function keyCheckFailureMessage(err: unknown): string {
  if (err instanceof ELAuthError || err instanceof LeoAuthError) return err.message;
  console.warn('[tokenomics] could not verify the API key', err);
  return 'We couldn’t check your key right now. Please try again in a moment.';
}

/**
 * Verify a pasted key with a real call, and only then store it. Storing a bad
 * key would switch off the capture fallback and leave the user with nothing.
 */
async function saveApiKey(provider: ApiKeyProvider, rawKey: string): Promise<ExtensionResponse> {
  const key = rawKey.trim();
  if (key.length === 0) return { kind: 'API_KEY_RESULT', ok: false, error: 'Paste a key first.' };

  try {
    if (provider === 'elevenlabs') await fetchElevenLabsUsage({ kind: 'apiKey', key });
    else await fetchLeonardoUsageWithApiKey(key);
  } catch (err) {
    return { kind: 'API_KEY_RESULT', ok: false, error: keyCheckFailureMessage(err) };
  }

  try {
    await setApiKey(provider, key);
  } catch (err) {
    // Nothing was stored: never fall back to saving the key unencrypted.
    console.warn('[tokenomics] could not store the API key encrypted', err);
    const error =
      keyStoreFailure(err, SAFARI_BUILD) === 'safari-update'
        ? 'Heads up: to keep your API key safe, we didn’t save it. This version of Safari can’t store it securely, but the newest one can. Update Safari in System Settings › General › Software Update, then paste your key again.'
        : 'Sorry, your browser couldn’t store your API key securely, so we didn’t save it. Please try again. If this keeps happening, try restarting your browser.';
    return { kind: 'API_KEY_RESULT', ok: false, error };
  }
  // Clear stale state from the old credential source, then poll with the key.
  if (provider === 'elevenlabs') {
    await setElevenLabsBackoff(null);
    void pollElevenLabs('manual', 'key-saved').catch(() => undefined);
  } else {
    await setLeonardoBackoff(null);
    void pollLeonardo('manual', 'key-saved').catch(() => undefined);
  }
  return { kind: 'API_KEY_RESULT', ok: true };
}

// ── ChatGPT counter ─────────────────────────────────────────

async function recordChatGPTMessage(model: string | null, ts: number): Promise<void> {
  const existing = await getChatGPTEvents();
  const event: ChatGPTMessageEvent = { ts, model };
  const next = pruneEvents([...existing, event], Date.now());
  await setChatGPTEvents(next);
  console.log(`[tokenomics] chatgpt message observed (model=${model ?? 'unknown'})`);
  await recomputeChatGPTSnapshot('message');
}

export function recomputeChatGPTSnapshot(why: TraceTrigger = 'refresh'): Promise<ReadOutcome> {
  return withTrace('chatgpt', why, (t) => readChatGPT(t));
}

async function readChatGPT(t: TraceRecorder): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await consentGate(t))) return 'no-consent';
  // Exact first: chat limits (conversation/init) + Codex allowance (/wham/usage)
  // via the web session token.
  // Safari with no usable chatgpt.com tab: keep whatever is stored (exact or
  // estimate). The estimate only changes when a tab reports a message anyway.
  const access = await accessOrNote('chatgpt', t);
  if (!access.ok) return access.state;
  const stored = await browser.storage.local.get('chatgptCaps');
  const prior = (stored.chatgptCaps as ChatGPTCaps | undefined) ?? {};
  let exactReading: Awaited<ReturnType<typeof fetchExactChatGPTReading>>;
  try {
    exactReading = await fetchExactChatGPTReading(prior, Date.now(), access.siteFetch);
  } catch (err) {
    traceReadError(t, err, { isAuth: (e) => e instanceof ChatGPTAuthError, isRateLimit: () => false });
    if (!(err instanceof ChatGPTAuthError)) throw err;
    // Signed out: no estimate either (it would count against a plan we can't see).
    await setChatGPTAuth('unauthenticated');
    await updateBadge();
    console.log('[tokenomics] chatgpt not signed in');
    await clearSiteTabState('chatgpt');
    return 'signed-out';
  }
  await clearSiteTabState('chatgpt');
  if (exactReading) {
    traceReadOk(t);
    await setChatGPTAuth('authenticated');
    await setProviderData({ chatgptCaps: exactReading.caps });
    const exact = exactReading.snapshot;
    await setChatGPTSnapshot(exact);
    scheduleBridgeSend('snapshot');
    await updateBadge();
    traceStored(t);
    return 'fresh';
  }

  // No exact reading. Three cases:
  // - a request the exact path needs failed (session error, network): a
  //   failed read, even though the estimate below still runs;
  // - an allowance endpoint answered 2xx but couldn't be read: bad shape,
  //   failed;
  // - the allowance endpoints were refused (tolerated, e.g. a plan without
  //   them): the estimate is this user's normal reading, so the read worked.
  const steps = t.steps();
  const unreadable = steps.some((s) => (s.step === 'codex-usage' || s.step === 'chat-limits') && s.result === 'ok');
  const exactFailed = t.hasFailure() || unreadable;
  t.step('parse', unreadable ? 'bad-shape' : 'skipped');
  t.outcome(!exactFailed);
  // Fallback: local-counter estimate (token/endpoint unavailable).
  const [events, plan] = await Promise.all([getChatGPTEvents(), getChatGPTPlanEffective()]);
  if (events.length === 0 && plan === 'unknown') {
    // Nothing observed yet and no plan known — leave the empty state alone.
    t.step('estimate', 'skipped');
    return 'estimate';
  }
  const snapshot = deriveSnapshot(events, plan);
  if (!snapshot) {
    // Free/Go (unlimited chat) or an untracked plan: no estimated meter. Only
    // drop a stored ESTIMATE; a good exact reading survives a transient failure.
    const stored = await getChatGPTSnapshot();
    if (stored?.estimated) await clearChatGPTSnapshot();
    scheduleBridgeSend('snapshot');
    await updateBadge();
    t.step('estimate', 'skipped');
    return 'estimate';
  }
  await setChatGPTSnapshot(snapshot);
  scheduleBridgeSend('snapshot');
  await updateBadge();
  t.step('estimate', 'ok', 'estimate');
  t.step('store', 'ok');
  return 'estimate';
}

async function redetectChatGPTPlan(trigger: PollTrigger, why: TraceTrigger = TRACE_TRIGGER[trigger]): Promise<void> {
  const t = startTrace('chatgpt', why);
  let detected = false;
  try {
    detected = await detectPlan(trigger, t);
  } finally {
    // Ended before the recompute below starts its own trace.
    await endTrace(t, 'chatgpt');
  }
  // As before tracing: a failed recompute here is logged, not thrown.
  if (detected) await recomputeChatGPTSnapshot(why).catch((err: unknown) => console.warn('[tokenomics] chatgpt plan detect failed', err));
}

/** True when a plan was found (the snapshot is then recomputed with it). */
async function detectPlan(trigger: PollTrigger, t: TraceRecorder): Promise<boolean> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await consentGate(t))) return false;
  const access = await accessOrNote('chatgpt', t);
  if (!access.ok) return false;
  try {
    const plan = await detectChatGPTPlan(access.siteFetch);
    t.step('plan', plan === 'unknown' ? 'skipped' : 'ok');
    await setChatGPTPlanAuto(plan);
    t.step('store', 'ok');
    console.log(`[tokenomics] chatgpt plan auto-detected as '${plan}' (${trigger})`);
    return plan !== 'unknown';
  } catch (err) {
    t.step(t.last()?.step === 'plan' ? 'store' : 'plan', t.last()?.step === 'plan' ? 'store-failed' : 'error');
    console.warn('[tokenomics] chatgpt plan detect failed', err);
    return false;
  }
}

// ── Toolbar badge ───────────────────────────────────────────

async function updateBadge(): Promise<void> {
  if (!(await hasConsent())) {
    await clearBadge();
    return;
  }
  const [pinned, claude, chatgpt, midjourney, geminiConsumer, elevenlabs, grok, perplexity, leonardo, suno, udio] =
    await Promise.all([
      getPinnedProvider(),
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
    ]);
  const live: Partial<Record<ProviderId, ProviderUsageSnapshot>> = {};
  if (claude) live.claude = claude;
  if (chatgpt) live.chatgpt = chatgpt;
  if (midjourney) live.midjourney = midjourney;
  if (geminiConsumer) live.geminiConsumer = geminiConsumer;
  if (elevenlabs) live.elevenlabs = elevenlabs;
  if (grok) live.grok = grok;
  if (perplexity) live.perplexity = perplexity;
  if (leonardo) live.leonardo = leonardo;
  if (suno) live.suno = suno;
  if (udio) live.udio = udio;

  const [signedOut, visibilityResult] = await Promise.all([
    getSignedOutProviders(),
    browser.storage.local.get('providerVisibility'),
  ]);
  const visibility = (visibilityResult['providerVisibility'] as Record<string, ProviderVisibilitySetting> | undefined) ?? {};
  const value = pickBadgeValue({ pinned, snapshots: live, visibility, signedOut, now: Date.now() });

  if (value === null) {
    await clearBadge();
    return;
  }
  await browser.action.setBadgeText({ text: `${value}%` });
  await browser.action.setBadgeBackgroundColor({ color: '#2F84BF' });
  if ('setBadgeTextColor' in browser.action) {
    await browser.action.setBadgeTextColor({ color: '#FFFFFF' });
  }
}

async function clearBadge(): Promise<void> {
  await browser.action.setBadgeText({ text: '' });
}
