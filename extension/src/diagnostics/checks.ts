/**
 * The self-test's checks. The same functions run in the diagnostics page and,
 * through a DIAGNOSTICS_RUN message, in the background, so the two can be
 * compared line by line. Only bundled into `--diagnostics` builds.
 *
 * Two phases. "main" covers everything that can only fail. "keystore" puts a
 * CryptoKey into IndexedDB, which in WebKit blocks the calling thread until the
 * browser hands over its key-wrapping key. In Safari's extension service
 * worker that put deadlocks the whole extension process (sampled on Safari
 * 27.2), so it runs last, on its own, and never in a Safari service worker.
 *
 * Nothing here prints a token, cookie, key, account name, email or body.
 */

import browser from 'webextension-polyfill';
import { hasConsent } from '../storage';
import { PROVIDER_ORIGINS } from '../site-access';
import { scriptContext } from '../background-context';
import { SAFARI_BUILD } from '../site-access';
import { nativeLog, newRunId, sendToNativeHandler, type NativeLog } from './native-log';
import { appendProgress } from './progress';
import { autoKeyStoreRepeatSkip, BACKGROUND_ATTEMPT_KEY, beginAttempt, finishAttempt, readAttempt } from './key-store-attempt';
import {
  backgroundKeyStoreSkip,
  describeContext,
  formatLine,
  prefixed,
  runCheck,
  SkipCheck,
  skippedKeyStoreChecks,
  describeError,
  type CheckResult,
} from './report';
import { describeSignIn, SIGN_IN_PROBES } from './sign-in-probes';
import { readChecks } from './read-checks';

export type DiagnosticsPhase = 'main' | 'keystore';

const SCRATCH_DB = 'tokenomics-selftest';
const SCRATCH_STORE = 'scratch';
const SCRATCH_STORAGE_KEY = 'tokenomicsSelfTestScratch';

/**
 * Results go out one at a time so the page can show progress (and where a
 * freeze hit). Awaited: a caller that saves each line must finish saving it
 * before the next check, which may freeze the process, starts.
 */
export type OnResult = (result: CheckResult) => void | Promise<void>;

// ── Environment ────────────────────────────────────────────

function declaredBackground(): string {
  const bg = (browser.runtime.getManifest() as { background?: Record<string, unknown> }).background ?? {};
  if (typeof bg['service_worker'] === 'string') return 'service_worker';
  if (Array.isArray(bg['scripts'])) return 'scripts';
  if (typeof bg['page'] === 'string') return 'page';
  return 'none';
}

// Set by build.mjs: "<short commit> <ISO build time>" in --diagnostics builds.
declare const __BUILD_STAMP__: string;

const INSTALL_ID_KEY = 'tokenomicsSelfTestInstallId';
/**
 * One per loaded copy of this script, so two runs from one background start
 * share it. Made on first use, not at load, so other builds drop it.
 */
let instanceId: string | null = null;
function instance(): string {
  instanceId ??= `${Math.random().toString(36).slice(2, 8)} since ${new Date().toISOString()}`;
  return instanceId;
}

/**
 * A random id saved once per browser profile (each Safari profile runs its own
 * copy of the extension with its own storage), so runs can be told apart by
 * profile without anything that names the user.
 *
 * Written to storage.local on the first self-test run, before and without
 * consent: it is six random characters, diagnostics builds only, and says
 * nothing about the user or their usage. "Stop reading and delete my data"
 * clears it with everything else; a later normal build leaves it unused.
 */
async function installId(): Promise<string> {
  const stored = (await browser.storage.local.get(INSTALL_ID_KEY))[INSTALL_ID_KEY];
  if (typeof stored === 'string') return stored;
  const fresh = Math.random().toString(36).slice(2, 8);
  await browser.storage.local.set({ [INSTALL_ID_KEY]: fresh });
  return `${fresh} (new)`;
}

async function environment(onResult: OnResult): Promise<void> {
  await onResult(await runCheck('env.build', async () => __BUILD_STAMP__ || 'no stamp'));
  await onResult(await runCheck('env.install', installId));
  await onResult(await runCheck('env.instance', async () => instance()));
  await onResult(await runCheck('env.userAgent', async () => navigator.userAgent));
  await onResult(await runCheck('env.version', async () => browser.runtime.getManifest().version));
  await onResult(await runCheck('env.context', async () => describeContext(scriptContext(), declaredBackground())));
}

// ── crypto.subtle ──────────────────────────────────────────

const AES = { name: 'AES-GCM', length: 256 } as const;

async function roundTrip(key: CryptoKey): Promise<void> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode('self-test'));
  const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed);
  if (new TextDecoder().decode(opened) !== 'self-test') throw new Error('decrypted text differs');
}

async function cryptoChecks(onResult: OnResult): Promise<void> {
  await onResult(await runCheck('crypto.digest', async () => {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('self-test'));
    return `${hash.byteLength} bytes`;
  }));
  await onResult(await runCheck('crypto.generateKey.nonExtractable', async () => {
    const key = await crypto.subtle.generateKey(AES, false, ['encrypt', 'decrypt']);
    return `extractable=${key.extractable}`;
  }));
  await onResult(await runCheck('crypto.generateKey.extractable', async () => {
    const key = await crypto.subtle.generateKey(AES, true, ['encrypt', 'decrypt']);
    return `extractable=${key.extractable}`;
  }));
  await onResult(await runCheck('crypto.importKey.raw', async () => {
    const key = await crypto.subtle.importKey('raw', crypto.getRandomValues(new Uint8Array(32)), 'AES-GCM', false, ['encrypt']);
    return `type=${key.type}`;
  }));
  // Encrypt and decrypt separately, so a hang names the call.
  const iv = crypto.getRandomValues(new Uint8Array(12));
  let key: CryptoKey | null = null;
  let sealed: ArrayBuffer | null = null;
  await onResult(await runCheck('crypto.encrypt', async () => {
    key = await crypto.subtle.generateKey(AES, false, ['encrypt', 'decrypt']);
    sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode('self-test'));
    return `${(sealed as ArrayBuffer).byteLength} bytes`;
  }));
  await onResult(await runCheck('crypto.decrypt', async () => {
    if (!key || !sealed) throw new SkipCheck('nothing encrypted');
    const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed);
    if (new TextDecoder().decode(opened) !== 'self-test') throw new Error('decrypted text differs');
    return 'matches';
  }));
}

// ── IndexedDB (scratch database, never tokenomics-secrets) ─

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openScratch(): Promise<IDBDatabase> {
  const req = indexedDB.open(SCRATCH_DB, 1);
  req.onupgradeneeded = () => req.result.createObjectStore(SCRATCH_STORE);
  return request(req);
}

/** One transaction on the scratch store, resolved on commit. */
async function scratchTx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openScratch();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(SCRATCH_STORE, mode);
      const req = run(tx.objectStore(SCRATCH_STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function deleteScratch(): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(SCRATCH_DB);
    req.onsuccess = () => resolve('deleted');
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve('blocked by another connection; will finish when it closes');
  });
}

async function indexedDbChecks(onResult: OnResult): Promise<void> {
  await onResult(await runCheck('idb.open', async () => {
    (await openScratch()).close();
    return `opened ${SCRATCH_DB}`;
  }));
  await onResult(await runCheck('idb.string.put', async () => {
    await scratchTx('readwrite', (s) => s.put('hello', 'text'));
    return 'stored';
  }));
  await onResult(await runCheck('idb.string.get', async () => {
    const back = await scratchTx('readonly', (s) => s.get('text'));
    if (back !== 'hello') throw new Error('read back a different value');
    return 'matches';
  }));
  await onResult(await runCheck('idb.string.delete', async () => {
    await scratchTx('readwrite', (s) => s.delete('text'));
    return 'deleted';
  }));
}

/** Storing and reading a CryptoKey from IndexedDB (the Safari service-worker freeze). */
async function keyStoreChecks(onResult: OnResult): Promise<void> {
  let key: CryptoKey | null = null;
  // generateKey is its own check (crypto.generateKey.*), so this line is the put alone.
  let fresh: CryptoKey | null = null;
  await onResult(await runCheck('idb.cryptoKey.generate', async () => {
    fresh = await crypto.subtle.generateKey(AES, false, ['encrypt', 'decrypt']);
    return 'non-extractable AES-GCM key made';
  }));
  await onResult(await runCheck('idb.cryptoKey.put', async () => {
    const toStore = fresh;
    if (!toStore) throw new SkipCheck('no key to store');
    await scratchTx('readwrite', (s) => s.put(toStore, 'key'));
    return 'stored';
  }));
  await onResult(await runCheck('idb.cryptoKey.get', async () => {
    const back = await scratchTx<unknown>('readonly', (s) => s.get('key'));
    if (!(back instanceof CryptoKey)) throw new Error(back === undefined ? 'nothing stored' : 'not a CryptoKey');
    key = back;
    return `CryptoKey, extractable=${back.extractable}`;
  }));
  await onResult(await runCheck('idb.cryptoKey.use', async () => {
    if (!key) throw new SkipCheck('no key read back');
    await roundTrip(key);
    return 'read-back key encrypts and decrypts';
  }));
  await onResult(await runCheck('idb.cryptoKey.delete', async () => {
    await scratchTx('readwrite', (s) => s.delete('key'));
    return 'deleted';
  }));
  await onResult(await runCheck('idb.deleteDatabase', deleteScratch));
}

// ── storage.local / storage.session ────────────────────────

interface AreaLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

async function areaRoundTrip(area: AreaLike | undefined): Promise<string> {
  if (!area) throw new Error('not available');
  const value = `t${Date.now()}`;
  await area.set({ [SCRATCH_STORAGE_KEY]: value });
  const back = (await area.get(SCRATCH_STORAGE_KEY))[SCRATCH_STORAGE_KEY];
  await area.remove(SCRATCH_STORAGE_KEY);
  if (back !== value) throw new Error('read back a different value');
  return 'set, get, remove';
}

async function storageChecks(onResult: OnResult): Promise<void> {
  const storage = browser.storage as unknown as { local: AreaLike; session?: AreaLike };
  await onResult(await runCheck('storage.local', () => areaRoundTrip(storage.local)));
  await onResult(await runCheck('storage.session', () => areaRoundTrip(storage.session)));
}

// ── Site access ────────────────────────────────────────────

async function permissionChecks(onResult: OnResult): Promise<void> {
  for (const origins of Object.values(PROVIDER_ORIGINS)) {
    for (const origin of origins ?? []) {
      await onResult(await runCheck(`permissions.${origin}`, async () =>
        (await browser.permissions.contains({ origins: [origin] })) ? 'granted' : 'not granted',
      ));
    }
  }
}

// ── Reachability and sign-in (consent-gated) ───────────────

async function fetchChecks(onResult: OnResult): Promise<void> {
  if (!(await hasConsent())) {
    await onResult(await runCheck('fetch', async () => {
      throw new SkipCheck('skipped: you haven’t agreed on the consent screen');
    }));
    return;
  }
  for (const probe of SIGN_IN_PROBES) {
    await onResult(await runCheck(`fetch.${probe.provider}`, async (signal) => {
      // A failed CORS check or a blocked request rejects here ("Load failed").
      const res = await fetch(probe.url, { credentials: 'include', headers: probe.headers, signal });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // Not JSON (an HTML sign-in page, say): treated as signed out.
      }
      return describeSignIn(res.status, probe.signedIn ? probe.signedIn(res.status, body) : null);
    }));
  }
}

// ── Registered content scripts ─────────────────────────────

async function scriptingChecks(onResult: OnResult): Promise<void> {
  await onResult(await runCheck('scripting.registered', async () => {
    const scripting = (browser as unknown as { scripting?: { getRegisteredContentScripts(): Promise<{ id: string; world?: string }[]> } }).scripting;
    if (!scripting) throw new SkipCheck('scripting API not available here');
    const scripts = await scripting.getRegisteredContentScripts();
    if (scripts.length === 0) return 'none registered';
    return scripts.map((s) => `${s.id} (${s.world ?? 'ISOLATED'})`).join(', ');
  }));
}

// ── Entry point ────────────────────────────────────────────

/**
 * Runs one section; a section that throws (instead of reporting a failed
 * check) becomes a `<section>: fail — crashed: …` line, and the run goes on.
 */
async function section(name: string, onResult: OnResult, run: (onResult: OnResult) => Promise<void>): Promise<void> {
  try {
    await run(onResult);
  } catch (err) {
    await onResult({ name, status: 'fail', detail: `selftest crashed: ${describeError(err)}`, ms: 0 });
  }
}

export async function runDiagnostics(phase: DiagnosticsPhase, onResult: OnResult): Promise<void> {
  if (phase === 'keystore') {
    await section('idb.cryptoKey', onResult, keyStoreChecks);
    return;
  }
  await section('env', onResult, environment);
  await section('crypto', onResult, cryptoChecks);
  await section('idb', onResult, indexedDbChecks);
  await section('storage', onResult, storageChecks);
  await section('permissions', onResult, permissionChecks);
  await section('fetch', onResult, fetchChecks);
  await section('scripting', onResult, scriptingChecks);
}

/**
 * The background's side of a page-started run: collect everything, answer
 * once. Each line is also saved as it finishes (see progress.ts), so a freeze
 * here still leaves the last finished check behind for the page to show after
 * a restart, and sent to the native log under `<runId>-bg-<phase>`.
 */
export async function collectDiagnostics(phase: DiagnosticsPhase, runId: string): Promise<CheckResult[]> {
  const log = nativeLog(`${runId}-bg-${phase}`, sendToNativeHandler);
  const results = await runBackgroundPhase(phase, log, { save: saveLine });
  await log.done();
  return results;
}

/**
 * The background's own run (`--diagnostics` builds, at start-up and on an
 * alarm; see auto-run.ts). Same checks as the page asks for, lines to the
 * native log only: storage.local only gets the key-store attempt marker.
 */
export async function runAutoSelfTest(): Promise<void> {
  // The profile's install id rides in the run id, so every line and the
  // closing `done` say which Safari profile ran it.
  const install = (await installId().catch(() => 'noinstall')).replace(/\s.*$/, '');
  const log = nativeLog(`${newRunId('auto')}-${install}`, sendToNativeHandler);
  await runBackgroundPhase('main', log);
  await runBackgroundPhase('keystore', log, { auto: true });
  await log.done();
}

interface PhaseOptions {
  /** Saves each line to storage.local (page-started runs). */
  save?: (line: string) => Promise<void>;
  /** The background's own run: announces the key-store checks and repeats them at most once per start. */
  auto?: boolean;
}

/**
 * One phase in the background, each line to `log` (and `save` if given).
 * Never runs the CryptoKey checks in a Safari service worker, whatever the
 * page asked: they deadlock it (the page checks first too; this is the guard).
 * Nor after an attempt that never finished (key-store-attempt.ts).
 */
async function runBackgroundPhase(
  phase: DiagnosticsPhase,
  log: NativeLog,
  { save, auto = false }: PhaseOptions = {},
): Promise<CheckResult[]> {
  const report = async (r: CheckResult) => {
    const line = formatLine(prefixed('worker', [r])[0] as CheckResult);
    await save?.(line);
    const sent = log.line(line);
    // The next key-store step may freeze the process: this line goes out first.
    if (phase === 'keystore') await sent;
  };
  if (phase === 'main') {
    const results = await collect(phase, report);
    // Background only: each provider read end to end (see read-checks.ts).
    const onReadResult = async (r: CheckResult) => {
      results.push(r);
      await report(r);
    };
    if (await hasConsent()) await section('read', onReadResult, readChecks);
    return results;
  }

  const skip = await claimKeyStoreChecks(log.runId, auto);
  if (skip) {
    const skipped = skippedKeyStoreChecks(skip);
    for (const r of skipped) await report(r);
    return skipped;
  }
  // Anything that returns, even an error, finishes the attempt: only a freeze leaves it open.
  let ok = false;
  try {
    if (auto) await log.line('started: worker key-store checks (CryptoKey in IndexedDB)');
    const results = await collect(phase, report);
    ok = results.every((r) => r.status === 'ok');
    return results;
  } finally {
    await finishAttempt(browser.storage.local, BACKGROUND_ATTEMPT_KEY, log.runId, ok);
    keyStoreBusy = false;
  }
}

async function collect(phase: DiagnosticsPhase, report: (r: CheckResult) => Promise<void>): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  await runDiagnostics(phase, async (r) => {
    results.push(r);
    await report(r);
  });
  return results;
}

// ── Key-store attempt marker (background) ──────────────────

// Module state lives as long as this background does, so "this start".
let keyStoreBusy = false;
let keyStoreRanThisStart = false;

/**
 * Why the background's CryptoKey checks must not run now, or null after
 * claiming them: the attempt marker is saved and `keyStoreBusy` is set, and
 * the caller must clear it.
 */
async function claimKeyStoreChecks(runId: string, auto: boolean): Promise<string | null> {
  const contextSkip = backgroundKeyStoreSkip(scriptContext(), SAFARI_BUILD);
  if (contextSkip) return contextSkip;
  // Checked and set with no await between, so two runs can't both pass.
  if (keyStoreBusy) return 'another key storage check is running right now';
  keyStoreBusy = true;
  const area = browser.storage.local;
  if (auto) {
    const repeat = autoKeyStoreRepeatSkip(await readAttempt(area, BACKGROUND_ATTEMPT_KEY).catch(() => null), keyStoreRanThisStart);
    if (repeat) {
      keyStoreBusy = false;
      return repeat;
    }
  }
  const decision = await beginAttempt(area, BACKGROUND_ATTEMPT_KEY, runId);
  if (!decision.run) {
    keyStoreBusy = false;
    return decision.reason;
  }
  keyStoreRanThisStart = true;
  return null;
}

/** Saving is evidence only: a failed write must not stop the self-test. */
async function saveLine(line: string): Promise<void> {
  await appendProgress(browser.storage.local, line).catch(() => undefined);
}
