import browser from 'webextension-polyfill';
import type { ChatGPTMessageEvent, ChatGPTPlan } from './chatgpt';
import type { PerplexityCaps } from './perplexity';
import { isProviderId, type ProviderId } from './types';
import type { AuthState, BackoffState, CachedValue, ProviderUsageSnapshot } from './snapshot';
import type { RenewalState } from './renewal';
import type { ExtensionMessage } from './messages';
import { CONSENT_VERSION, isConsentGranted } from './consent-state';
import { withTimeout } from './timeout';
import { parsePopupColor, type PopupColor } from './popup-color';
import { parseTextSize, type TextSize } from './text-size';
import {
  decryptSecret,
  encryptSecret,
  indexedDbKeyStore,
  isEncryptedSecret,
  memoryArea,
  migrateStoredSecrets,
  refuseCryptoKeysWhen,
  removeKeyStore,
  SECRET_STEP_TIMEOUT_MS,
  removedFlagKey,
  type KeyStore,
  type KeyStoreFailure,
  type StorageAreaLike,
} from './secrets';
import { cryptoKeysDeadlockHere } from './background-context';

const KEYS = {
  selectedTab: 'selectedTab',
  consent: 'consent',
  pinnedProvider: 'pinnedProvider',
  claudeOrgId: 'claudeOrgId',
  claudeSnapshot: 'claudeSnapshot',
  claudeAuth: 'claudeAuth',
  claudeBackoff: 'claudeBackoff',
  chatgptSnapshot: 'chatgptSnapshot',
  chatgptAuth: 'chatgptAuth',
  chatgptEvents: 'chatgptEvents',
  chatgptPlanAuto: 'chatgptPlanAuto',
  chatgptPlanOverride: 'chatgptPlanOverride',
  midjourneySnapshot: 'midjourneySnapshot',
  midjourneyAuth: 'midjourneyAuth',
  midjourneyBackoff: 'midjourneyBackoff',
  geminiConsumerSnapshot: 'geminiConsumerSnapshot',
  elevenLabsSnapshot: 'elevenLabsSnapshot',
  elevenLabsAuth: 'elevenLabsAuth',
  elevenLabsBackoff: 'elevenLabsBackoff',
  // ElevenLabs Firebase token (from elevenlabs-grab content script).
  // Session storage only — see SECRET STORAGE below.
  elevenLabsFirebaseToken: 'elevenLabsFirebaseToken',
  // Grok
  grokSnapshot: 'grokSnapshot',
  grokAuth: 'grokAuth',
  grokBackoff: 'grokBackoff',
  // Perplexity
  perplexitySnapshot: 'perplexitySnapshot',
  perplexityAuth: 'perplexityAuth',
  perplexityBackoff: 'perplexityBackoff',
  // Perplexity inferred per-quota caps (high-water-mark — the endpoint returns
  // remaining-only with no totals and no plan field, so the cap is the max
  // remaining ever observed).
  perplexityCaps: 'perplexityCaps',
  /** Legacy shared plan cache (read-only fallback); see PLAN_CACHE_KEY. */
  planCache: 'planCache',
  perplexityPlanCache: 'perplexityPlanCache',
  grokPlanCache: 'grokPlanCache',
  // Leonardo
  leonardoSnapshot: 'leonardoSnapshot',
  leonardoAuth: 'leonardoAuth',
  leonardoBackoff: 'leonardoBackoff',
  // Leonardo credentials (from the leonardo content script). Session storage only.
  leonardoIdToken: 'leonardoIdToken',
  leonardoUserSub: 'leonardoUserSub',
  // User-pasted API keys (optional). When set, the matching reader uses the
  // vendor's official endpoint and the captured site token is deleted.
  // Stored encrypted (EncryptedSecret). Never read by bridge.ts — keys stay in the browser.
  elevenLabsApiKey: 'elevenLabsApiKey',
  leonardoApiKey: 'leonardoApiKey',
  leonardoRenewal: 'leonardoRenewal',
  sunoRenewal: 'sunoRenewal',
  // Suno (snapshot only — fetched in-page by suno-watch; no token is ever stored)
  sunoSnapshot: 'sunoSnapshot',
  // Udio (cookie-auth SW poll, like Grok)
  udioSnapshot: 'udioSnapshot',
  udioAuth: 'udioAuth',
  udioBackoff: 'udioBackoff',
  // UI preference: show site names instead of vendor logos
  showSiteNames: 'showSiteNames',
  // UI preference: one tab per company (ChatGPT + Codex, Gemini + Gemini CLI)
  groupByCompany: 'groupByCompany',
} as const;

const ORG_ID_TTL_MS = 24 * 60 * 60 * 1000;

interface CachedOrgId {
  value: string;
  expiresAt: number;
  /** Plan label for the cached org ('' = unknown). Absent on entries written
   *  before 1.1.3, which are treated as a cache miss so the plan gets filled in. */
  plan?: string;
}

// ── selectedTab ─────────────────────────────────────────────

// ── Consent ────────────────────────────────────────────────────────
//
// Chrome Web Store User Data policy (Aug 2026): nothing may be read until the
// user agrees to an in-extension disclosure. Every reader checks this first,
// and every write of provider data re-checks it (see setProviderData), so a
// read still in flight when the user withdraws can't put data back.

export { CONSENT_VERSION };

export async function hasConsent(): Promise<boolean> {
  const result = await browser.storage.local.get(KEYS.consent);
  return isConsentGranted(result[KEYS.consent]);
}

/**
 * Writes provider data (usage, tokens, auth state, caches) only while consent
 * stands. The check sits at the write because a fetch started before "Stop
 * reading and delete my data" can finish after storage was cleared.
 */
export async function setProviderData(items: Record<string, unknown>): Promise<void> {
  if (!(await hasConsent())) return;
  await browser.storage.local.set(items);
}

export async function grantConsent(): Promise<void> {
  await browser.storage.local.set({
    [KEYS.consent]: { version: CONSENT_VERSION, grantedAt: Date.now() },
  });
}

/** Withdraws consent and deletes everything the extension has stored. */
export async function revokeConsentAndClear(): Promise<void> {
  // First (while our data still exists) the service worker asks the Mac to drop
  // the readings this browser bridged; then everything local goes.
  const notice: ExtensionMessage = { kind: 'REVOKE_CONSENT' };
  await browser.runtime.sendMessage(notice).catch(() => undefined);
  await browser.storage.local.clear();
  await clearSecrets();
}

// ── SECRET STORAGE ──────────────────────────────────────────
//
// Captured sign-in tokens: memory-only session storage (never on disk, gone
// when the browser quits). Pasted API keys: encrypted in storage.local, key in
// IndexedDB. See secrets.ts.

// Read lazily: storage.session exists from Chrome 102 / Safari 16.4, but a
// browser without it gets an in-memory variable, never disk.
let fallbackSession: StorageAreaLike | null = null;
function sessionArea(): StorageAreaLike {
  const session = (browser.storage as { session?: StorageAreaLike }).session;
  if (session) return session;
  fallbackSession ??= memoryArea();
  return fallbackSession;
}

// The Safari build must never store or read a CryptoKey from a service worker
// (it deadlocks the extension; see refuseCryptoKeysWhen). Its background is a
// page, so this is a guard against the manifest regressing. Checked per call,
// so pages (popup, options) that import this module are never affected.
// Chrome and Edge workers store CryptoKeys fine; esbuild drops the guard there.
declare const __SAFARI_BUILD__: boolean | undefined;
let keyStore: KeyStore =
  typeof __SAFARI_BUILD__ !== 'undefined' && __SAFARI_BUILD__ === true
    ? refuseCryptoKeysWhen(() => cryptoKeysDeadlockHere(true), indexedDbKeyStore())
    : indexedDbKeyStore();

/** Tests swap in an in-memory store (node has no IndexedDB). */
export function setKeyStoreForTests(store: KeyStore): void {
  keyStore = store;
}

/** Writes a captured token only while consent stands, like setProviderData. */
async function setSessionSecret(items: Record<string, unknown>): Promise<void> {
  if (!(await hasConsent())) return;
  await sessionArea().set(items);
}

/**
 * Deletes the in-memory tokens and the encryption key (the ciphertext goes
 * with storage.local). Called on revoke from the page that revokes, and by the
 * service worker when it sees consent go, since only it can reach its own
 * in-memory fallback.
 */
export async function clearSecrets(): Promise<void> {
  await sessionArea().clear().catch(() => undefined);
  await removeKeyStore(keyStore).catch((err) => console.warn('[tokenomics] could not delete the key store', err));
}

/**
 * Service-worker start: moves secrets stored in plaintext by older versions.
 * `safariBuild` picks the removed-key wording (see keyStoreFailure).
 */
export async function migrateSecrets(safariBuild = false): Promise<void> {
  await migrateStoredSecrets(browser.storage.local, keyStore, {
    capturedTokens: [KEYS.elevenLabsFirebaseToken, KEYS.leonardoIdToken, KEYS.leonardoUserSub],
    apiKeys: [KEYS.elevenLabsApiKey, KEYS.leonardoApiKey],
    consentKey: KEYS.consent,
  }, safariBuild);
}

export async function getSelectedTab(): Promise<ProviderId | null> {
  const result = await browser.storage.local.get(KEYS.selectedTab);
  const raw = result[KEYS.selectedTab];
  return isProviderId(raw) ? raw : null;
}

export async function setSelectedTab(tab: ProviderId): Promise<void> {
  await browser.storage.local.set({ [KEYS.selectedTab]: tab });
}

// ── pinnedProvider ──────────────────────────────────────────

export async function getPinnedProvider(): Promise<ProviderId | null> {
  const result = await browser.storage.local.get(KEYS.pinnedProvider);
  const raw = result[KEYS.pinnedProvider];
  return isProviderId(raw) ? raw : null;
}

export async function setPinnedProvider(provider: ProviderId | null): Promise<void> {
  if (provider === null) {
    await browser.storage.local.remove(KEYS.pinnedProvider);
  } else {
    await browser.storage.local.set({ [KEYS.pinnedProvider]: provider });
  }
}

// ── Claude org id cache (24h TTL) ───────────────────────────

export interface CachedClaudeOrg {
  id: string;
  plan: string;
}

export async function getCachedOrg(): Promise<CachedClaudeOrg | null> {
  const result = await browser.storage.local.get(KEYS.claudeOrgId);
  const raw = result[KEYS.claudeOrgId] as CachedOrgId | undefined;
  if (!raw || typeof raw.value !== 'string' || typeof raw.plan !== 'string') return null;
  if (Date.now() > raw.expiresAt) return null;
  return { id: raw.value, plan: raw.plan };
}

export async function setCachedOrg(org: CachedClaudeOrg): Promise<void> {
  const cached: CachedOrgId = { value: org.id, plan: org.plan, expiresAt: Date.now() + ORG_ID_TTL_MS };
  await setProviderData({ [KEYS.claudeOrgId]: cached });
}

export async function clearCachedOrg(): Promise<void> {
  await browser.storage.local.remove(KEYS.claudeOrgId);
}

// ── Claude snapshot ─────────────────────────────────────────

export async function getClaudeSnapshot(): Promise<ProviderUsageSnapshot | null> {
  const result = await browser.storage.local.get(KEYS.claudeSnapshot);
  const raw = result[KEYS.claudeSnapshot];
  if (!raw || typeof raw !== 'object') return null;
  return raw as ProviderUsageSnapshot;
}

export async function setClaudeSnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  await setProviderData({ [KEYS.claudeSnapshot]: snapshot });
}

// ── Claude auth state ───────────────────────────────────────

export async function getClaudeAuth(): Promise<AuthState> {
  const result = await browser.storage.local.get(KEYS.claudeAuth);
  const raw = result[KEYS.claudeAuth];
  if (raw === 'authenticated' || raw === 'unauthenticated') return raw;
  return 'unknown';
}

export async function setClaudeAuth(state: AuthState): Promise<void> {
  await setProviderData({ [KEYS.claudeAuth]: state });
}

// ── ChatGPT snapshot (derived from counter) ─────────────────

export async function getChatGPTSnapshot(): Promise<ProviderUsageSnapshot | null> {
  const result = await browser.storage.local.get(KEYS.chatgptSnapshot);
  const raw = result[KEYS.chatgptSnapshot];
  if (!raw || typeof raw !== 'object') return null;
  return raw as ProviderUsageSnapshot;
}

export async function setChatGPTSnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  await setProviderData({ [KEYS.chatgptSnapshot]: snapshot });
}

/** Drop a stale estimate (e.g. the plan turned out to have no message cap). */
export async function clearChatGPTSnapshot(): Promise<void> {
  await browser.storage.local.remove(KEYS.chatgptSnapshot);
}

export async function setChatGPTAuth(state: AuthState): Promise<void> {
  await setProviderData({ [KEYS.chatgptAuth]: state });
}

// ── Sign-in state, all readers at once ──────────────────────

const AUTH_KEYS: Partial<Record<ProviderId, string>> = {
  claude: KEYS.claudeAuth,
  chatgpt: KEYS.chatgptAuth,
  midjourney: KEYS.midjourneyAuth,
  elevenlabs: KEYS.elevenLabsAuth,
  grok: KEYS.grokAuth,
  perplexity: KEYS.perplexityAuth,
  leonardo: KEYS.leonardoAuth,
  udio: KEYS.udioAuth,
};

/** Storage keys whose change can flip a provider between signed in and signed out. */
export const AUTH_STORAGE_KEYS: readonly string[] = Object.values(AUTH_KEYS);

/**
 * Providers whose last read was refused as signed out / expired. Their stored
 * reading is kept (the Mac ages it out) but must not be shown as current.
 */
export async function getSignedOutProviders(): Promise<Set<ProviderId>> {
  const result = await browser.storage.local.get([...AUTH_STORAGE_KEYS]);
  const out = new Set<ProviderId>();
  for (const [id, key] of Object.entries(AUTH_KEYS)) {
    if (result[key] === 'unauthenticated') out.add(id as ProviderId);
  }
  return out;
}

// ── ChatGPT counter (rolling log of message events) ─────────

export async function getChatGPTEvents(): Promise<ChatGPTMessageEvent[]> {
  const result = await browser.storage.local.get(KEYS.chatgptEvents);
  const raw = result[KEYS.chatgptEvents];
  if (!Array.isArray(raw)) return [];
  return raw as ChatGPTMessageEvent[];
}

export async function setChatGPTEvents(events: ChatGPTMessageEvent[]): Promise<void> {
  await setProviderData({ [KEYS.chatgptEvents]: events });
}

// ── ChatGPT plan (auto-detected + manual override) ──────────

export async function getChatGPTPlanAuto(): Promise<ChatGPTPlan> {
  const result = await browser.storage.local.get(KEYS.chatgptPlanAuto);
  const raw = result[KEYS.chatgptPlanAuto];
  return isChatGPTPlan(raw) ? raw : 'unknown';
}

export async function setChatGPTPlanAuto(plan: ChatGPTPlan): Promise<void> {
  await setProviderData({ [KEYS.chatgptPlanAuto]: plan });
}

export async function getChatGPTPlanOverride(): Promise<ChatGPTPlan | null> {
  const result = await browser.storage.local.get(KEYS.chatgptPlanOverride);
  const raw = result[KEYS.chatgptPlanOverride];
  return isChatGPTPlan(raw) && raw !== 'unknown' ? raw : null;
}

export async function setChatGPTPlanOverride(plan: ChatGPTPlan | null): Promise<void> {
  if (plan === null || plan === 'unknown') {
    await browser.storage.local.remove(KEYS.chatgptPlanOverride);
  } else {
    await browser.storage.local.set({ [KEYS.chatgptPlanOverride]: plan });
  }
}

/** Resolves the effective plan: manual override wins; otherwise auto. */
export async function getChatGPTPlanEffective(): Promise<ChatGPTPlan> {
  const [override, auto] = await Promise.all([
    getChatGPTPlanOverride(),
    getChatGPTPlanAuto(),
  ]);
  return override ?? auto;
}

const CHATGPT_PLANS: readonly string[] = [
  'free', 'go', 'plus', 'prolite', 'pro', 'promax', 'team', 'business', 'enterprise', 'edu', 'unknown',
];

function isChatGPTPlan(value: unknown): value is ChatGPTPlan {
  return typeof value === 'string' && CHATGPT_PLANS.includes(value);
}

// ── ElevenLabs Firebase token (from content script) ─────────

export async function getElevenLabsFirebaseToken(): Promise<string | null> {
  const result = await sessionArea().get(KEYS.elevenLabsFirebaseToken);
  const raw = result[KEYS.elevenLabsFirebaseToken];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/** A captured token the API refused: drop it so it isn't re-sent every poll until the next visit. */
export async function clearElevenLabsFirebaseToken(): Promise<void> {
  await sessionArea().remove(KEYS.elevenLabsFirebaseToken);
}

export async function setElevenLabsFirebaseToken(token: string): Promise<void> {
  await setSessionSecret({ [KEYS.elevenLabsFirebaseToken]: token });
}

// ── Grok snapshot ───────────────────────────────────────────

export async function getGrokSnapshot(): Promise<ProviderUsageSnapshot | null> {
  const result = await browser.storage.local.get(KEYS.grokSnapshot);
  const raw = result[KEYS.grokSnapshot];
  if (!raw || typeof raw !== 'object') return null;
  return raw as ProviderUsageSnapshot;
}

export async function setGrokSnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  await setProviderData({ [KEYS.grokSnapshot]: snapshot });
}

// ── Grok auth state ─────────────────────────────────────────

export async function getGrokAuth(): Promise<AuthState> {
  const result = await browser.storage.local.get(KEYS.grokAuth);
  const raw = result[KEYS.grokAuth];
  if (raw === 'authenticated' || raw === 'unauthenticated') return raw;
  return 'unknown';
}

export async function setGrokAuth(state: AuthState): Promise<void> {
  await setProviderData({ [KEYS.grokAuth]: state });
}

// ── Perplexity snapshot ─────────────────────────────────────

export async function getPerplexitySnapshot(): Promise<ProviderUsageSnapshot | null> {
  const result = await browser.storage.local.get(KEYS.perplexitySnapshot);
  const raw = result[KEYS.perplexitySnapshot];
  if (!raw || typeof raw !== 'object') return null;
  return raw as ProviderUsageSnapshot;
}

export async function setPerplexitySnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  await setProviderData({ [KEYS.perplexitySnapshot]: snapshot });
}

// ── Perplexity auth state ───────────────────────────────────

export async function getPerplexityAuth(): Promise<AuthState> {
  const result = await browser.storage.local.get(KEYS.perplexityAuth);
  const raw = result[KEYS.perplexityAuth];
  if (raw === 'authenticated' || raw === 'unauthenticated') return raw;
  return 'unknown';
}

export async function setPerplexityAuth(state: AuthState): Promise<void> {
  await setProviderData({ [KEYS.perplexityAuth]: state });
}

// ── Perplexity inferred caps (high-water-mark) ──────────────

export async function getPerplexityCaps(): Promise<PerplexityCaps> {
  const result = await browser.storage.local.get(KEYS.perplexityCaps);
  const raw = result[KEYS.perplexityCaps];
  if (!raw || typeof raw !== 'object') return {};
  const caps = raw as PerplexityCaps;
  // Only surface finite, non-negative numbers; ignore anything else.
  const out: PerplexityCaps = {};
  if (typeof caps.pro === 'number' && caps.pro >= 0) out.pro = caps.pro;
  if (typeof caps.research === 'number' && caps.research >= 0) out.research = caps.research;
  if (typeof caps.labs === 'number' && caps.labs >= 0) out.labs = caps.labs;
  return out;
}

export async function setPerplexityCaps(caps: PerplexityCaps): Promise<void> {
  await setProviderData({ [KEYS.perplexityCaps]: caps });
}

// ── Plan caches (Perplexity settings, Grok subscriptions) ───

// One key per provider: Grok and Perplexity poll on the same alarm period, and a
// shared map written read-modify-write let one poll put back the other's old entry.
const PLAN_CACHE_KEY: Record<'perplexity' | 'grok', string> = {
  perplexity: KEYS.perplexityPlanCache,
  grok: KEYS.grokPlanCache,
};

function asCachedValue<T>(raw: unknown): CachedValue<T> | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as CachedValue<T>;
  return typeof c.at === 'number' && c.value !== undefined ? c : null;
}

export async function getPlanCache<T>(provider: 'perplexity' | 'grok'): Promise<CachedValue<T> | null> {
  const result = await browser.storage.local.get([PLAN_CACHE_KEY[provider], KEYS.planCache]);
  const own = asCachedValue<T>(result[PLAN_CACHE_KEY[provider]]);
  if (own) return own;
  // Entries written before the per-provider keys; they age out within the cache TTL.
  const legacy = result[KEYS.planCache];
  return legacy && typeof legacy === 'object' ? asCachedValue<T>((legacy as Record<string, unknown>)[provider]) : null;
}

export async function setPlanCache<T>(provider: 'perplexity' | 'grok', value: CachedValue<T>): Promise<void> {
  await setProviderData({ [PLAN_CACHE_KEY[provider]]: value });
}

// ── Leonardo snapshot ───────────────────────────────────────

export async function getLeonardoSnapshot(): Promise<ProviderUsageSnapshot | null> {
  const result = await browser.storage.local.get(KEYS.leonardoSnapshot);
  const raw = result[KEYS.leonardoSnapshot];
  if (!raw || typeof raw !== 'object') return null;
  return raw as ProviderUsageSnapshot;
}

export async function setLeonardoSnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  await setProviderData({ [KEYS.leonardoSnapshot]: snapshot });
}

// ── Renewal tracking (learned cycle day; see renewal.ts) ────

export type RenewalProvider = 'leonardo' | 'suno';

const RENEWAL_KEY: Record<RenewalProvider, string> = {
  leonardo: KEYS.leonardoRenewal,
  suno: KEYS.sunoRenewal,
};

export async function getRenewal(provider: RenewalProvider): Promise<RenewalState | null> {
  const result = await browser.storage.local.get(RENEWAL_KEY[provider]);
  const raw = result[RENEWAL_KEY[provider]];
  if (!raw || typeof raw !== 'object') return null;
  return raw as RenewalState;
}

export async function setRenewal(provider: RenewalProvider, state: RenewalState): Promise<void> {
  await setProviderData({ [RENEWAL_KEY[provider]]: state });
}

// ── Leonardo auth state ─────────────────────────────────────

export async function getLeonardoAuth(): Promise<AuthState> {
  const result = await browser.storage.local.get(KEYS.leonardoAuth);
  const raw = result[KEYS.leonardoAuth];
  if (raw === 'authenticated' || raw === 'unauthenticated') return raw;
  return 'unknown';
}

export async function setLeonardoAuth(state: AuthState): Promise<void> {
  await setProviderData({ [KEYS.leonardoAuth]: state });
}

// ── Leonardo Cognito credentials (from content script) ──────

export async function getLeonardoCredentials(): Promise<{ idToken: string; userSub: string } | null> {
  const result = await sessionArea().get([KEYS.leonardoIdToken, KEYS.leonardoUserSub]);
  const idToken = result[KEYS.leonardoIdToken];
  const userSub = result[KEYS.leonardoUserSub];
  if (typeof idToken !== 'string' || typeof userSub !== 'string') return null;
  if (idToken.length === 0 || userSub.length === 0) return null;
  return { idToken, userSub };
}

/** Captured credentials the API refused: drop them so they aren't re-sent every poll. */
export async function clearLeonardoCredentials(): Promise<void> {
  await sessionArea().remove([KEYS.leonardoIdToken, KEYS.leonardoUserSub]);
}

export async function setLeonardoCredentials(idToken: string, userSub: string): Promise<void> {
  await setSessionSecret({
    [KEYS.leonardoIdToken]: idToken,
    [KEYS.leonardoUserSub]: userSub,
  });
}

// ── User-pasted API keys (ElevenLabs, Leonardo) ─────────────
//
// Saving a key also deletes the site token captured earlier, so the extension
// holds one credential per site, not both. Removing a key just drops it; the
// capture path resumes the next time the user visits the site.

export type ApiKeyProvider = 'elevenlabs' | 'leonardo';

const API_KEY_STORAGE: Record<ApiKeyProvider, string> = {
  elevenlabs: KEYS.elevenLabsApiKey,
  leonardo: KEYS.leonardoApiKey,
};

const CAPTURED_TOKEN_STORAGE: Record<ApiKeyProvider, string[]> = {
  elevenlabs: [KEYS.elevenLabsFirebaseToken],
  leonardo: [KEYS.leonardoIdToken, KEYS.leonardoUserSub],
};

/** Snapshot + auth + backoff keys, cleared whenever the credential source changes. */
const READER_STATE_STORAGE: Record<ApiKeyProvider, string[]> = {
  elevenlabs: [KEYS.elevenLabsSnapshot, KEYS.elevenLabsAuth, KEYS.elevenLabsBackoff],
  leonardo: [KEYS.leonardoSnapshot, KEYS.leonardoAuth, KEYS.leonardoBackoff],
};

/**
 * The decrypted key, or null when none is saved or it can't be decrypted (key
 * store lost or value damaged) — the options page then asks for a key again.
 * Background worker only; pages ask via API_KEY_STATUS. On Safari 17 the
 * worker can't store a CryptoKey in IndexedDB at all (WebKit bug 183167, fixed
 * in Safari 18), so no key can be saved there and the start-up migration
 * deletes an old plaintext key instead of keeping it.
 */
export async function getApiKey(provider: ApiKeyProvider): Promise<string | null> {
  return (await lookupApiKey(provider)).key;
}

/** Throws (storing nothing) if the key can't be encrypted. */
export async function setApiKey(provider: ApiKeyProvider, key: string): Promise<void> {
  // Checked before encrypting too: the first encryption creates the key store.
  if (!(await hasConsent())) return;
  const encrypted = await encryptSecret(key, keyStore);
  if (!(await hasConsent())) {
    // Revoked while encrypting: the revoke may have deleted the key store
    // before encryptSecret created it, which would leave an orphan key.
    await removeKeyStore(keyStore).catch(() => undefined);
    return;
  }
  await setProviderData({ [API_KEY_STORAGE[provider]]: encrypted });
  await sessionArea().remove(CAPTURED_TOKEN_STORAGE[provider]);
  await browser.storage.local.remove(removedFlagKey(API_KEY_STORAGE[provider]));
}

/**
 * Whether the key store works now, e.g. after a Safari update, so the removed-
 * key notice can say whether updating is still needed. Consent-gated: it
 * touches IndexedDB. Uses a throwaway key, never the real one.
 */
export async function canStoreApiKeyNow(): Promise<boolean> {
  if (!(await hasConsent())) return false;
  // probe() limits its own steps; this also bounds a store that doesn't.
  return withTimeout('probe key store', 2 * SECRET_STEP_TIMEOUT_MS, () => keyStore.probe()).catch(() => false);
}

/** Why the migration deleted this provider's old key, or null if it didn't. */
export async function getApiKeyRemoved(provider: ApiKeyProvider): Promise<KeyStoreFailure | null> {
  const flag = removedFlagKey(API_KEY_STORAGE[provider]);
  const result = await browser.storage.local.get(flag);
  const raw = result[flag];
  return raw === 'safari-update' || raw === 'storage-error' ? raw : null;
}

/**
 * Removes the key and the data read with it; the capture fallback takes over.
 * Also dismisses the removed-key notice, which otherwise stays until a save.
 */
export async function removeApiKey(provider: ApiKeyProvider): Promise<void> {
  await browser.storage.local.remove([
    API_KEY_STORAGE[provider],
    removedFlagKey(API_KEY_STORAGE[provider]),
    ...READER_STATE_STORAGE[provider],
  ]);
}

// ── Label mode (site names vs logos) ────────────────────────

/** null = the user never chose; callers fall back to the build default. */
export async function getShowSiteNames(): Promise<boolean | null> {
  const result = await browser.storage.local.get(KEYS.showSiteNames);
  const raw = result[KEYS.showSiteNames];
  return typeof raw === 'boolean' ? raw : null;
}

export async function setShowSiteNames(value: boolean): Promise<void> {
  await browser.storage.local.set({ [KEYS.showSiteNames]: value });
}

/** Group by company: on unless the user turned it off (matches the Mac app's default). */
export async function getGroupByCompany(): Promise<boolean> {
  const result = await browser.storage.local.get(KEYS.groupByCompany);
  return result[KEYS.groupByCompany] !== false;
}

export async function setGroupByCompany(value: boolean): Promise<void> {
  await browser.storage.local.set({ [KEYS.groupByCompany]: value });
}

// ── Suno snapshot ───────────────────────────────────────────

export async function getSunoSnapshot(): Promise<ProviderUsageSnapshot | null> {
  const result = await browser.storage.local.get(KEYS.sunoSnapshot);
  const raw = result[KEYS.sunoSnapshot];
  if (!raw || typeof raw !== 'object') return null;
  return raw as ProviderUsageSnapshot;
}

export async function setSunoSnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  await setProviderData({ [KEYS.sunoSnapshot]: snapshot });
}

// ── Udio snapshot ───────────────────────────────────────────

export async function getUdioSnapshot(): Promise<ProviderUsageSnapshot | null> {
  const result = await browser.storage.local.get(KEYS.udioSnapshot);
  const raw = result[KEYS.udioSnapshot];
  if (!raw || typeof raw !== 'object') return null;
  return raw as ProviderUsageSnapshot;
}

export async function setUdioSnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  await setProviderData({ [KEYS.udioSnapshot]: snapshot });
}

// ── Udio auth state ─────────────────────────────────────────

export async function getUdioAuth(): Promise<AuthState> {
  const result = await browser.storage.local.get(KEYS.udioAuth);
  const raw = result[KEYS.udioAuth];
  return raw === 'authenticated' || raw === 'unauthenticated' ? raw : 'unknown';
}

export async function setUdioAuth(state: AuthState): Promise<void> {
  await setProviderData({ [KEYS.udioAuth]: state });
}

// ── Rate-limit backoff (generalised per-provider) ──────────

type BackoffKey =
  | typeof KEYS.claudeBackoff
  | typeof KEYS.midjourneyBackoff
  | typeof KEYS.elevenLabsBackoff
  | typeof KEYS.grokBackoff
  | typeof KEYS.perplexityBackoff
  | typeof KEYS.leonardoBackoff
  | typeof KEYS.udioBackoff;

async function getBackoffForKey(key: BackoffKey): Promise<BackoffState | null> {
  const result = await browser.storage.local.get(key);
  const raw = result[key];
  if (
    !raw ||
    typeof raw !== 'object' ||
    typeof (raw as BackoffState).until !== 'number' ||
    typeof (raw as BackoffState).nextDelayMs !== 'number'
  ) {
    return null;
  }
  return raw as BackoffState;
}

async function setBackoffForKey(key: BackoffKey, state: BackoffState | null): Promise<void> {
  if (state === null) {
    await browser.storage.local.remove(key);
  } else {
    await setProviderData({ [key]: state });
  }
}

/** Claude rate-limit backoff. */
export async function getBackoff(): Promise<BackoffState | null> {
  return getBackoffForKey(KEYS.claudeBackoff);
}

export async function setBackoff(state: BackoffState | null): Promise<void> {
  return setBackoffForKey(KEYS.claudeBackoff, state);
}

/** Midjourney rate-limit backoff. */
export async function getMidjourneyBackoff(): Promise<BackoffState | null> {
  return getBackoffForKey(KEYS.midjourneyBackoff);
}

export async function setMidjourneyBackoff(state: BackoffState | null): Promise<void> {
  return setBackoffForKey(KEYS.midjourneyBackoff, state);
}

// ── Midjourney snapshot ─────────────────────────────────────

export async function getMidjourneySnapshot(): Promise<ProviderUsageSnapshot | null> {
  const result = await browser.storage.local.get(KEYS.midjourneySnapshot);
  const raw = result[KEYS.midjourneySnapshot];
  if (!raw || typeof raw !== 'object') return null;
  return raw as ProviderUsageSnapshot;
}

export async function setMidjourneySnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  await setProviderData({ [KEYS.midjourneySnapshot]: snapshot });
}

// ── Midjourney auth state ───────────────────────────────────

export async function getMidjourneyAuth(): Promise<AuthState> {
  const result = await browser.storage.local.get(KEYS.midjourneyAuth);
  const raw = result[KEYS.midjourneyAuth];
  if (raw === 'authenticated' || raw === 'unauthenticated') return raw;
  return 'unknown';
}

export async function setMidjourneyAuth(state: AuthState): Promise<void> {
  await setProviderData({ [KEYS.midjourneyAuth]: state });
}

// ── Gemini consumer snapshot (web app, via content script) ──

export async function getGeminiConsumerSnapshot(): Promise<ProviderUsageSnapshot | null> {
  const result = await browser.storage.local.get(KEYS.geminiConsumerSnapshot);
  const raw = result[KEYS.geminiConsumerSnapshot];
  if (!raw || typeof raw !== 'object') return null;
  return raw as ProviderUsageSnapshot;
}

export async function setGeminiConsumerSnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  await setProviderData({ [KEYS.geminiConsumerSnapshot]: snapshot });
}

// ── ElevenLabs snapshot ─────────────────────────────────────

export async function getElevenLabsSnapshot(): Promise<ProviderUsageSnapshot | null> {
  const result = await browser.storage.local.get(KEYS.elevenLabsSnapshot);
  const raw = result[KEYS.elevenLabsSnapshot];
  if (!raw || typeof raw !== 'object') return null;
  return raw as ProviderUsageSnapshot;
}

export async function setElevenLabsSnapshot(snapshot: ProviderUsageSnapshot): Promise<void> {
  await setProviderData({ [KEYS.elevenLabsSnapshot]: snapshot });
}

// ── ElevenLabs auth state ───────────────────────────────────

export async function getElevenLabsAuth(): Promise<AuthState> {
  const result = await browser.storage.local.get(KEYS.elevenLabsAuth);
  const raw = result[KEYS.elevenLabsAuth];
  if (raw === 'authenticated' || raw === 'unauthenticated') return raw;
  return 'unknown';
}

export async function setElevenLabsAuth(state: AuthState): Promise<void> {
  await setProviderData({ [KEYS.elevenLabsAuth]: state });
}

// ── ElevenLabs rate-limit backoff ───────────────────────────

export async function getElevenLabsBackoff(): Promise<BackoffState | null> {
  return getBackoffForKey(KEYS.elevenLabsBackoff);
}

export async function setElevenLabsBackoff(state: BackoffState | null): Promise<void> {
  return setBackoffForKey(KEYS.elevenLabsBackoff, state);
}

// ── Grok rate-limit backoff ─────────────────────────────────

export async function getGrokBackoff(): Promise<BackoffState | null> {
  return getBackoffForKey(KEYS.grokBackoff);
}

export async function setGrokBackoff(state: BackoffState | null): Promise<void> {
  return setBackoffForKey(KEYS.grokBackoff, state);
}

// ── Perplexity rate-limit backoff ───────────────────────────

export async function getPerplexityBackoff(): Promise<BackoffState | null> {
  return getBackoffForKey(KEYS.perplexityBackoff);
}

export async function setPerplexityBackoff(state: BackoffState | null): Promise<void> {
  return setBackoffForKey(KEYS.perplexityBackoff, state);
}

// ── Leonardo rate-limit backoff ─────────────────────────────

export async function getLeonardoBackoff(): Promise<BackoffState | null> {
  return getBackoffForKey(KEYS.leonardoBackoff);
}

export async function setLeonardoBackoff(state: BackoffState | null): Promise<void> {
  return setBackoffForKey(KEYS.leonardoBackoff, state);
}

// ── Udio rate-limit backoff ─────────────────────────────────

export async function getUdioBackoff(): Promise<BackoffState | null> {
  return getBackoffForKey(KEYS.udioBackoff);
}

export async function setUdioBackoff(state: BackoffState | null): Promise<void> {
  return setBackoffForKey(KEYS.udioBackoff, state);
}

// ── API key lookup with its state (read traces) ─────────────

export type ApiKeyLookup = { key: string; state: 'ok' } | { key: null; state: 'none' | 'undecryptable' };

/**
 * getApiKey, also saying whether a stored key failed to decrypt, so a read
 * trace can tell "no key" from "key store error". The same single storage
 * read; the key itself never leaves the background.
 */
export async function lookupApiKey(provider: ApiKeyProvider): Promise<ApiKeyLookup> {
  const storageKey = API_KEY_STORAGE[provider];
  const raw = (await browser.storage.local.get(storageKey))[storageKey];
  // A pre-1.1.5 plaintext key not yet migrated: still the user's key, so use it.
  if (typeof raw === 'string') return raw.length > 0 ? { key: raw, state: 'ok' } : { key: null, state: 'none' };
  if (!isEncryptedSecret(raw)) return { key: null, state: 'none' };
  const key = await decryptSecret(raw, keyStore);
  if (key === null) {
    console.warn(`[tokenomics] ${provider} API key could not be decrypted; treating it as not set`);
    return { key: null, state: 'undecryptable' };
  }
  return { key, state: 'ok' };
}

// ── Popup text size ─────────────────────────────────────────
//
// Local to this browser profile (the Mac sync schema has no text-size field).
// Cleared with everything else by "Stop reading and delete my data".

export const TEXT_SIZE_KEY = 'textSize';

export async function getTextSize(): Promise<TextSize> {
  const result = await browser.storage.local.get(TEXT_SIZE_KEY);
  return parseTextSize(result[TEXT_SIZE_KEY]);
}

export async function setTextSize(size: TextSize): Promise<void> {
  await browser.storage.local.set({ [TEXT_SIZE_KEY]: size });
}

// ── Popup color ─────────────────────────────────────────────
// Local to this browser profile, like the text size.

export const POPUP_COLOR_KEY = 'popupColor';

export async function getPopupColor(): Promise<PopupColor> {
  const result = await browser.storage.local.get(POPUP_COLOR_KEY);
  return parsePopupColor(result[POPUP_COLOR_KEY]);
}

export async function setPopupColor(color: PopupColor): Promise<void> {
  await browser.storage.local.set({ [POPUP_COLOR_KEY]: color });
}

// ── Per-provider status keys (settings "Last read", problem report) ──
//
// Read-only view of where each web reader keeps its reading, sign-in state and
// rate-limit backoff, so the settings page can describe a provider's state
// without knowing storage layout. Providers the Mac app reads have none.

export interface ProviderStatusKeys {
  snapshot: string;
  auth?: string;
  backoff?: string;
}

export const PROVIDER_STATUS_KEYS: Partial<Record<ProviderId, ProviderStatusKeys>> = {
  claude: { snapshot: KEYS.claudeSnapshot, auth: KEYS.claudeAuth, backoff: KEYS.claudeBackoff },
  chatgpt: { snapshot: KEYS.chatgptSnapshot, auth: KEYS.chatgptAuth },
  midjourney: { snapshot: KEYS.midjourneySnapshot, auth: KEYS.midjourneyAuth, backoff: KEYS.midjourneyBackoff },
  geminiConsumer: { snapshot: KEYS.geminiConsumerSnapshot },
  elevenlabs: { snapshot: KEYS.elevenLabsSnapshot, auth: KEYS.elevenLabsAuth, backoff: KEYS.elevenLabsBackoff },
  grok: { snapshot: KEYS.grokSnapshot, auth: KEYS.grokAuth, backoff: KEYS.grokBackoff },
  perplexity: { snapshot: KEYS.perplexitySnapshot, auth: KEYS.perplexityAuth, backoff: KEYS.perplexityBackoff },
  leonardo: { snapshot: KEYS.leonardoSnapshot, auth: KEYS.leonardoAuth, backoff: KEYS.leonardoBackoff },
  suno: { snapshot: KEYS.sunoSnapshot },
  udio: { snapshot: KEYS.udioSnapshot, auth: KEYS.udioAuth, backoff: KEYS.udioBackoff },
};
