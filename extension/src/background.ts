// Must stay the first import: in --diagnostics builds it reports this start
// before any other module runs (see diagnostics/boot.ts).
import { bootLine, reportCrash } from './diagnostics/boot';
import browser from 'webextension-polyfill';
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

import { hasBillingNumbers as hasSunoBillingNumbers, mapToSnapshot as mapSunoSnapshot, toRenewalPoll as sunoRenewalPoll } from './suno';
import type { ExtensionMessage, ExtensionResponse } from './messages';
import { collectDiagnostics } from './diagnostics/checks';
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
} from './storage';
import { keyStoreFailure } from './secrets';
import { isConsentGranted } from './consent-state';
import type { ProviderId } from './types';
import type { ProviderVisibilitySetting } from './bridge-types';
import { pickBadgeValue } from './badge';
import { registerMainWorldScripts, toRegisteredScripts, type ManifestContentScript } from './main-world-scripts';
import { askPageReadersToReadNow, describePageReads } from './page-readers';
import {
  checkStalePageReaders,
  continueInstallProbe,
  pageReaderHeal,
  pageReadWaiters,
  startInstallProbe,
} from './page-reader-background';
import { isDuplicateReading } from './duplicate-readings';
import { providersForOrigins } from './site-access';
import { clearSiteTabState, noteSiteTabState, siteAccessFor } from './site-transport';
import type { TabReadProvider } from './site-requests';
import type { ReadOutcome } from './read-outcome';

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

// Register the command handler so bridge.ts can trigger re-polls without
// importing background.ts (which would create a circular dependency).
registerRefreshWebProvidersHandler(async () => {
  if (!(await hasConsent())) return;
  detach(pollClaude('manual'));
  detach(pollMidjourney('manual'));
  detach(pollElevenLabs('manual'));
  detach(pollGrok('manual'));
  detach(pollPerplexity('manual'));
  detach(pollLeonardo('manual'));
  detach(pollUdio('manual'));
  detach(recomputeChatGPTSnapshot());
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

function startAllReaders(): void {
  detach(pollClaude('install'));
  detach(pollMidjourney('install'));
  detach(pollElevenLabs('install'));
  detach(pollGrok('install'));
  detach(pollPerplexity('install'));
  detach(pollLeonardo('install'));
  detach(pollUdio('install'));
  detach(redetectChatGPTPlan('install'));
}

browser.runtime.onInstalled.addListener(async () => {
  // Safari: content scripts in tabs open before this install or update are
  // cut off. Ask those tabs to read now; one that doesn't answer gets its
  // scripts back (page-reader-background.ts). No-op on Chrome and Edge.
  void startInstallProbe()
    .then((summary) => {
      if (__DIAGNOSTICS__ && summary) bootLine(`install probe: ${describePageReads(summary)}`);
    })
    .catch((err) => reportCrash('probing page readers after install', err));
  await scheduleAlarms();
  // Fires on install AND update, so a new consent version is asked for too.
  // Nothing is read until the user agrees on the consent screen.
  if (!(await hasConsent())) {
    void browser.runtime.openOptionsPage();
    return;
  }
  startAllReaders();
});

/**
 * Read one provider now, respecting a rate-limit backoff. Used when a site's
 * activity or a new site grant means there is something fresh to read.
 * Gemini and Suno are read from their own pages, so they have no entry.
 */
const READ_NOW: Partial<Record<ProviderId, () => Promise<unknown>>> = {
  chatgpt: () => recomputeChatGPTSnapshot(),
  claude: () => pollClaude('activity'),
  grok: () => pollGrok('activity'),
  perplexity: () => pollPerplexity('activity'),
  midjourney: () => pollMidjourney('activity'),
  udio: () => pollUdio('activity'),
  leonardo: () => pollLeonardo('activity'),
  elevenlabs: () => pollElevenLabs('activity'),
};

/**
 * Starts READ_NOW's read for `provider` if it has one. Own properties only:
 * the id comes from a message, and "constructor" or "toString" must not
 * reach Object.prototype.
 */
function readNow(provider: string): void {
  if (!Object.prototype.hasOwnProperty.call(READ_NOW, provider)) return;
  void READ_NOW[provider as ProviderId]?.().catch(() => undefined);
}

// Safari grants sites one at a time (see site-access.ts). When the user allows
// one, from the popup's button or from Safari's own prompt, read the providers
// that use it right away instead of waiting for the next timer.
if (SAFARI_BUILD) {
  browser.permissions.onAdded.addListener(async (added) => {
    if (!(await hasConsent())) return;
    for (const provider of providersForOrigins(added.origins ?? [])) {
      readNow(provider);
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
  else if (alarm.name === CHATGPT_ALARM) detach(recomputeChatGPTSnapshot());
  else if (alarm.name === BRIDGE_HEARTBEAT_ALARM) {
    void sendBridgeBatch('heartbeat').catch(() => undefined);
    // A window can reset with no new reading (Gemini/Suno read only while their
    // tab is open); re-evaluating each minute drops it from the badge.
    void updateBadge();
    // Safari: an open Gemini/Suno tab whose reading went stale is asked to
    // read now, and repaired if its script is cut off. Consent-gated here
    // because the heartbeat itself runs without consent.
    if (__SAFARI_BUILD__) void probeOrCheckStale();
  }
});

/**
 * Safari, each heartbeat: for the first 10 minutes after an install or
 * update, look again for the open page-reader tabs (Safari's tabs.query can
 * miss them at first); otherwise the stale check, which is consent-gated
 * because the heartbeat itself runs without consent.
 */
async function probeOrCheckStale(): Promise<void> {
  try {
    const probe = await continueInstallProbe();
    if (probe) {
      if (__DIAGNOSTICS__) bootLine(`install probe (heartbeat): ${describePageReads(probe)}`);
      return;
    }
    if (!(await hasConsent())) return;
    for (const { reads } of await checkStalePageReaders()) {
      if (__DIAGNOSTICS__) bootLine(`stale check: ${describePageReads(reads)}`);
    }
  } catch (err) {
    reportCrash('page-reader probe or stale check', err);
  }
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  // "Stop reading and delete my data" clears storage: drop the badge. (The Mac
  // was already told to forget this browser's readings — REVOKE_CONSENT below.)
  if ('consent' in changes && !isConsentGranted(changes['consent']?.newValue)) {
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
    detach(recomputeChatGPTSnapshot());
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
    claude: () => pollClaude('alarm'),
    chatgpt: () => recomputeChatGPTSnapshot(),
    midjourney: () => pollMidjourney('alarm'),
    grok: () => pollGrok('alarm'),
    perplexity: () => pollPerplexity('alarm'),
    udio: () => pollUdio('alarm'),
    leonardo: () => pollLeonardo('alarm'),
    elevenlabs: () => pollElevenLabs('alarm'),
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
      startAllReaders();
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
      if (__DIAGNOSTICS__) {
        const copy = /^[a-z0-9]{1,16}$/.test(msg.copy) ? msg.copy : 'invalid';
        const status = ['started', 'took over', 'retired'].includes(msg.status) ? msg.status : 'invalid';
        bootLine(`page reader copy ${msg.site === 'suno' ? 'suno' : 'gemini'} ${copy} in tab ${sender.tab?.id ?? '?'}: ${status}`);
      }
      return { kind: 'ACK' };
    }

    // Self-test builds: say a page reader's reading arrived (never its values).
    const received = (outcome: string) =>
      bootLine(`received ${msg.kind} from tab ${sender.tab?.id ?? '?'}; ${outcome}`);

    // Before consent, drop anything that carries user data (tokens, usage).
    // CHATGPT_SET_PLAN is a plain user preference from the options page.
    if (msg.kind !== 'CHATGPT_SET_PLAN' && !(await hasConsent())) {
      if (__DIAGNOSTICS__ && (msg.kind === 'GEMINI_USAGE' || msg.kind === 'SUNO_BILLING')) received('dropped: no consent');
      return { kind: 'ACK' };
    }

    if (msg.kind === 'GEMINI_USAGE') {
      // Two copies of the page's scripts (possible in Safari) send the same
      // reading within moments: store it once.
      if (isDuplicateReading(`gemini:${sender.tab?.id}`, msg.snapshot)) {
        if (__DIAGNOSTICS__) received('duplicate, not stored again');
        return { kind: 'ACK' };
      }
      // Snapshot was parsed in the content script and relayed here.
      try {
        await setGeminiConsumerSnapshot(msg.snapshot);
      } catch (err) {
        if (__DIAGNOSTICS__) received(`store failed: ${describeError(err)}`);
        throw err;
      }
      if (__DIAGNOSTICS__) received('stored');
      scheduleBridgeSend('snapshot');
      await updateBadge();
      console.log('[tokenomics] gemini consumer snapshot received', msg.snapshot);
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
      // Billing numbers were fetched inside the suno.com page (no token reaches
      // us). The API sends no reset date, so learn it from the refill.
      if (isDuplicateReading(`suno:${sender.tab?.id}`, msg.billing)) {
        if (__DIAGNOSTICS__) received('duplicate, not stored again');
        return { kind: 'ACK' };
      }
      if (!hasSunoBillingNumbers(msg.billing)) {
        if (__DIAGNOSTICS__) received('dropped: no credit numbers');
        console.warn('[tokenomics] suno billing had no credit numbers; keeping the last reading');
        return { kind: 'ACK' };
      }
      const now = Date.now();
      const poll = sunoRenewalPoll(msg.billing, now);
      let snapshot = mapSunoSnapshot(msg.billing, now);
      if (poll) {
        const renewal = trackRenewal(await getRenewal('suno'), poll.balance, poll.purchased, now, SUNO_DAILY_CREDITS);
        await setRenewal('suno', renewal);
        snapshot = applyRenewal(poll, renewal, now);
      }
      try {
        await setSunoSnapshot(snapshot);
      } catch (err) {
        if (__DIAGNOSTICS__) received(`store failed: ${describeError(err)}`);
        throw err;
      }
      if (__DIAGNOSTICS__) received('stored');
      scheduleBridgeSend('snapshot');
      await updateBadge();
      console.log('[tokenomics] suno snapshot received', snapshot);
      return { kind: 'ACK' };
    }

    if (__SAFARI_BUILD__ && msg.kind === 'SITE_OPENED') {
      // Safari reads cookie sites only through their open tab; one just
      // loaded or came back into view. 'activity' respects a rate-limit backoff.
      // A private window's tab is never read through (tab-fetch.ts), so it
      // doesn't start a read either.
      if (sender.tab?.incognito) return { kind: 'ACK' };
      readNow(msg.provider);
      return { kind: 'ACK' };
    }

    if (msg.kind === 'SITE_ACTIVITY') {
      // The content script already waited (5 s / 30 s / 90 s after the send), so
      // refresh now — unless the site is rate-limiting us ('activity' respects backoff).
      readNow(msg.provider);
      return { kind: 'ACK' };
    }

    if (msg.kind === 'ELEVENLABS_TOKEN') {
      // With an API key set we never keep the site's token.
      if (await getApiKey('elevenlabs')) return { kind: 'ACK' };
      // Firebase token from the elevenlabs-grab content script. Cache it and
      // immediately trigger a usage poll with the fresh token.
      await setElevenLabsFirebaseToken(msg.token);
      console.log('[tokenomics] elevenlabs firebase token received — triggering poll');
      detach(pollElevenLabs('manual'));
      return { kind: 'ACK' };
    }

    if (msg.kind === 'LEONARDO_TOKEN') {
      if (await getApiKey('leonardo')) return { kind: 'ACK' };
      // Cognito credentials from the leonardo-grab content script. Cache and poll.
      await setLeonardoCredentials(msg.idToken, msg.userSub);
      console.log('[tokenomics] leonardo cognito token received — triggering poll');
      detach(pollLeonardo('manual'));
      return { kind: 'ACK' };
    }

    if (msg.kind === 'CHATGPT_MESSAGE') {
      await recordChatGPTMessage(msg.model, msg.ts);
      return { kind: 'ACK' };
    }

    if (msg.kind === 'CHATGPT_SET_PLAN') {
      if (msg.plan === 'auto') {
        await setChatGPTPlanOverride(null);
        await redetectChatGPTPlan('manual');
      } else {
        await setChatGPTPlanOverride(msg.plan);
      }
      await recomputeChatGPTSnapshot();
      return { kind: 'ACK' };
    }

    // The popup closes too soon to run the bridge's debounced send itself.
    if (msg.kind === 'ORDER_CHANGED') {
      scheduleBridgeSend('settings');
      return { kind: 'ACK' };
    }

    if (msg.kind === 'SYNC_NOW') {
      void sendBridgeBatch('settings').catch(() => undefined);
      return { kind: 'ACK' };
    }

    if (msg.kind === 'REFRESH_REQUESTED') {
      // Refresh also forces a sync with the Mac (the manual fallback).
      void sendBridgeBatch('settings').catch(() => undefined);
      // geminiConsumer and suno read inside their own tabs: ask those tabs to
      // read now. Bounded and never rejects; not counted in `failed`, since a
      // closed or sleeping tab isn't a failed read.
      const pageReads = askPageReadersToReadNow(browser.tabs, pageReadWaiters, { heal: pageReaderHeal() }).then((r) => {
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
          await recomputeChatGPTSnapshot();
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

export async function pollClaude(trigger: PollTrigger): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await hasConsent())) return 'no-consent';
  const existing = await getBackoff();
  if (skipForBackoff(trigger, existing, Date.now())) {
    console.log(`[tokenomics] skipping claude ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const access = await accessOrNote('claude');
  if (!access.ok) return access.state;

  try {
    const snapshot = await fetchClaudeUsage(access.siteFetch);
    await setClaudeSnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setClaudeAuth('authenticated');
    await setBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] claude poll ok (${trigger})`, snapshot);
    await clearSiteTabState('claude');
    return 'fresh';
  } catch (err) {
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
async function accessOrNote(provider: TabReadProvider) {
  const access = await siteAccessFor(provider);
  if (!access.ok) {
    await noteSiteTabState(provider, access.state);
    console.log(`[tokenomics] ${provider}: ${access.state === 'no-tab' ? 'no tab open' : 'tab needs a reload'}, keeping the last reading`);
  }
  return access;
}

function nextBackoff(prev: { nextDelayMs: number } | null) {
  const delay = prev?.nextDelayMs ?? BACKOFF_INITIAL_MS;
  return {
    until: Date.now() + delay,
    nextDelayMs: Math.min(delay * 2, BACKOFF_MAX_MS),
  };
}

// ── Midjourney poll ─────────────────────────────────────────

export async function pollMidjourney(trigger: PollTrigger): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await hasConsent())) return 'no-consent';
  const existing = await getMidjourneyBackoff();
  if (skipForBackoff(trigger, existing, Date.now())) {
    console.log(`[tokenomics] skipping midjourney ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const access = await accessOrNote('midjourney');
  if (!access.ok) return access.state;

  try {
    const snapshot = await fetchMidjourneyUsage(access.siteFetch);
    await setMidjourneySnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setMidjourneyAuth('authenticated');
    await setMidjourneyBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] midjourney poll ok (${trigger})`, snapshot);
    await clearSiteTabState('midjourney');
    return 'fresh';
  } catch (err) {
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
export async function pollElevenLabs(trigger: PollTrigger): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await hasConsent())) return 'no-consent';
  const existing = await getElevenLabsBackoff();
  if (skipForBackoff(trigger, existing, Date.now())) {
    console.log(`[tokenomics] skipping elevenlabs ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const apiKey = await getApiKey('elevenlabs');
  const firebaseToken = apiKey ? null : await getElevenLabsFirebaseToken();
  if (!apiKey && !firebaseToken) {
    // No token yet — the content script hasn't run (user hasn't visited elevenlabs.io).
    console.log('[tokenomics] elevenlabs: no firebase token cached yet, skipping poll');
    return 'no-credentials';
  }

  try {
    const snapshot = await fetchElevenLabsUsage(
      apiKey ? { kind: 'apiKey', key: apiKey } : { kind: 'bearer', token: firebaseToken ?? '' },
    );
    await setElevenLabsSnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setElevenLabsAuth('authenticated');
    await setElevenLabsBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] elevenlabs poll ok (${trigger})`, snapshot);
    return 'fresh';
  } catch (err) {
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

export async function pollGrok(trigger: PollTrigger): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await hasConsent())) return 'no-consent';
  const existing = await getGrokBackoff();
  if (skipForBackoff(trigger, existing, Date.now())) {
    console.log(`[tokenomics] skipping grok ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const access = await accessOrNote('grok');
  if (!access.ok) return access.state;

  try {
    const { snapshot, plan } = await fetchGrokUsage(await getPlanCache<GrokPlanInfo>('grok'), access.siteFetch);
    if (plan) await setPlanCache('grok', plan);
    await setGrokSnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setGrokAuth('authenticated');
    await setGrokBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] grok poll ok (${trigger})`, snapshot);
    await clearSiteTabState('grok');
    return 'fresh';
  } catch (err) {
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

export async function pollPerplexity(trigger: PollTrigger): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await hasConsent())) return 'no-consent';
  const existing = await getPerplexityBackoff();
  if (skipForBackoff(trigger, existing, Date.now())) {
    console.log(`[tokenomics] skipping perplexity ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const access = await accessOrNote('perplexity');
  if (!access.ok) return access.state;

  try {
    const priorCaps = await getPerplexityCaps();
    const { snapshot, caps, plan } = await fetchPerplexityUsage(
      priorCaps,
      await getPlanCache<PerplexityPlan>('perplexity'),
      access.siteFetch,
    );
    await setPlanCache('perplexity', plan);
    await setPerplexityCaps(caps);
    await setPerplexitySnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setPerplexityAuth('authenticated');
    await setPerplexityBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] perplexity poll ok (${trigger})`, snapshot);
    await clearSiteTabState('perplexity');
    return 'fresh';
  } catch (err) {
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

export async function pollUdio(trigger: PollTrigger): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await hasConsent())) return 'no-consent';
  const existing = await getUdioBackoff();
  if (skipForBackoff(trigger, existing, Date.now())) {
    console.log(`[tokenomics] skipping udio ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const access = await accessOrNote('udio');
  if (!access.ok) return access.state;

  try {
    const stored = await browser.storage.local.get('udioPool');
    const { snapshot, pool } = await fetchUdioUsage((stored.udioPool as MonthlyPool | undefined) ?? null, access.siteFetch);
    await setProviderData({ udioPool: pool });
    await setUdioSnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setUdioAuth('authenticated');
    await setUdioBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] udio poll ok (${trigger})`, snapshot);
    await clearSiteTabState('udio');
    return 'fresh';
  } catch (err) {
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
export async function pollLeonardo(trigger: PollTrigger): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await hasConsent())) return 'no-consent';
  const existing = await getLeonardoBackoff();
  if (skipForBackoff(trigger, existing, Date.now())) {
    console.log(`[tokenomics] skipping leonardo ${trigger} poll, backoff until`, new Date(existing?.until ?? 0));
    return 'backoff';
  }

  const apiKey = await getApiKey('leonardo');
  // Session endpoint first (fresh token; in Safari read through an open
  // app.leonardo.ai tab, see site-transport.ts); credentials captured by the
  // content script are the fallback. The balance itself is read from the
  // background with that token, so a captured one still reads with no tab.
  // A tab that didn't answer (Safari) still leaves the captured credentials.
  let accessError: unknown = null;
  const access = apiKey
    ? null
    : await siteAccessFor('leonardo').catch((err: unknown) => {
        accessError = err;
        return null;
      });
  const sessionCreds = access?.ok ? await fetchLeonardoSessionCredentials(access.siteFetch) : null;
  const capturedCreds = apiKey || sessionCreds ? null : await getLeonardoCredentials();
  const creds = sessionCreds ?? capturedCreds;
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
    const poll = apiKey
      ? await fetchLeonardoUsageWithApiKey(apiKey)
      : await fetchLeonardoUsage(creds?.idToken ?? '', creds?.userSub ?? '');
    const now = Date.now();
    const renewal = trackRenewal(await getRenewal('leonardo'), poll.balance, poll.purchased, now, LEONARDO_DAILY_TOKENS);
    await setRenewal('leonardo', renewal);
    const snapshot = applyRenewal(poll, renewal, now);
    await setLeonardoSnapshot(snapshot);
    scheduleBridgeSend('snapshot');
    await setLeonardoAuth('authenticated');
    await setLeonardoBackoff(null);
    await updateBadge();
    console.log(`[tokenomics] leonardo poll ok (${trigger})`, snapshot);
    if (access?.ok) await clearSiteTabState('leonardo');
    return 'fresh';
  } catch (err) {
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
    void pollElevenLabs('manual').catch(() => undefined);
  } else {
    await setLeonardoBackoff(null);
    void pollLeonardo('manual').catch(() => undefined);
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
  await recomputeChatGPTSnapshot();
}

export async function recomputeChatGPTSnapshot(): Promise<ReadOutcome> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await hasConsent())) return 'no-consent';
  // Exact first: chat limits (conversation/init) + Codex allowance (/wham/usage)
  // via the web session token.
  // Safari with no usable chatgpt.com tab: keep whatever is stored (exact or
  // estimate). The estimate only changes when a tab reports a message anyway.
  const access = await accessOrNote('chatgpt');
  if (!access.ok) return access.state;
  const stored = await browser.storage.local.get('chatgptCaps');
  const prior = (stored.chatgptCaps as ChatGPTCaps | undefined) ?? {};
  let exactReading: Awaited<ReturnType<typeof fetchExactChatGPTReading>>;
  try {
    exactReading = await fetchExactChatGPTReading(prior, Date.now(), access.siteFetch);
  } catch (err) {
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
    await setChatGPTAuth('authenticated');
    await setProviderData({ chatgptCaps: exactReading.caps });
    const exact = exactReading.snapshot;
    await setChatGPTSnapshot(exact);
    scheduleBridgeSend('snapshot');
    await updateBadge();
    return 'fresh';
  }

  // Fallback: local-counter estimate (token/endpoint unavailable).
  const [events, plan] = await Promise.all([getChatGPTEvents(), getChatGPTPlanEffective()]);
  if (events.length === 0 && plan === 'unknown') {
    // Nothing observed yet and no plan known — leave the empty state alone.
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
    return 'estimate';
  }
  await setChatGPTSnapshot(snapshot);
  scheduleBridgeSend('snapshot');
  await updateBadge();
  return 'estimate';
}

async function redetectChatGPTPlan(trigger: PollTrigger): Promise<void> {
  // Re-checked here, at the fetch, not only by callers: every path (alarm, site
  // activity, Mac command, plan change) must stop reading once consent is gone.
  if (!(await hasConsent())) return;
  const access = await accessOrNote('chatgpt');
  if (!access.ok) return;
  try {
    const plan = await detectChatGPTPlan(access.siteFetch);
    await setChatGPTPlanAuto(plan);
    console.log(`[tokenomics] chatgpt plan auto-detected as '${plan}' (${trigger})`);
    if (plan !== 'unknown') await recomputeChatGPTSnapshot();
  } catch (err) {
    console.warn('[tokenomics] chatgpt plan detect failed', err);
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
