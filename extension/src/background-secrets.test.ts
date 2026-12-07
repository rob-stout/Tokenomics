// Must be imported before anything that imports the polyfill (storage.ts).
import { mockLocal, mockSession, resetMockBrowser } from './__mocks__/browser';
import { after, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { fakeKeyStore } from './__mocks__/key-store';
import { canStoreApiKeyNow, getApiKeyRemoved, setApiKey, setElevenLabsFirebaseToken, setKeyStoreForTests } from './storage';
import type { ExtensionMessage, ExtensionResponse } from './messages';
import { setSecretStepTimeoutForTests } from './secrets';

/**
 * The service worker's key handlers, driven through its real onMessage and
 * storage.onChanged listeners. background.ts registers listeners on import, so
 * the mock gains the event objects it needs first.
 */
const onMessage: ((msg: unknown) => Promise<ExtensionResponse | undefined>)[] = [];
const onChanged: ((changes: Record<string, { newValue?: unknown }>, area: string) => void)[] = [];
const ignore = { addListener: () => undefined };
const g = globalThis as any;
Object.assign(g.browser.runtime, {
  onMessage: { addListener: (fn: (typeof onMessage)[number]) => onMessage.push(fn) },
  onInstalled: ignore,
  onStartup: ignore,
});
g.browser.alarms = { onAlarm: ignore, create: async () => undefined, clear: async () => true };
g.browser.action = { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined };
g.browser.storage.onChanged = { addListener: (fn: (typeof onChanged)[number]) => onChanged.push(fn) };
// The Chrome/Edge value of the build-time define (see build.mjs).
g.__SAFARI_MAIN_WORLD_SCRIPTS__ = null;
// Not a --diagnostics build.
g.__DIAGNOSTICS__ = false;

const KEY = 'sk_live_1234567890abcdef';

async function loadWorker(): Promise<void> {
  if (onMessage.length > 0) return;
  // The bridge has no native host here; its start-up ping just fails quietly.
  g.chrome.runtime.sendNativeMessage ??= () => undefined;
  await import('./background');
}

async function send(msg: ExtensionMessage): Promise<ExtensionResponse | undefined> {
  return onMessage[0](msg);
}

const realFetch = g.fetch;
after(() => {
  g.fetch = realFetch;
});

function stubFetch(body: unknown, status = 200): void {
  g.fetch = async () => new Response(JSON.stringify(body), { status });
}

test('worker: API_KEY_STATUS reports a saved key, no key, and the removed-key notice', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore());
  await loadWorker();

  assert.deepEqual(await send({ kind: 'API_KEY_STATUS', provider: 'elevenlabs' }), {
    kind: 'API_KEY_STATUS',
    saved: false,
    removed: null,
    canStoreNow: false,
  });
  await setApiKey('elevenlabs', KEY);
  assert.deepEqual(await send({ kind: 'API_KEY_STATUS', provider: 'elevenlabs' }), {
    kind: 'API_KEY_STATUS',
    saved: true,
    removed: null,
    canStoreNow: false,
  });
  mockLocal.data['leonardoApiKeyRemoved'] = 'storage-error';
  assert.deepEqual(await send({ kind: 'API_KEY_STATUS', provider: 'leonardo' }), {
    kind: 'API_KEY_STATUS',
    saved: false,
    removed: 'storage-error',
    canStoreNow: false,
  });
});

test('worker: a key that verifies but cannot be encrypted is refused and nothing is stored', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore({ failSave: true }));
  await loadWorker();
  stubFetch({ character_count: 1, character_limit: 10 });

  const res = await send({ kind: 'API_KEY_SAVE', provider: 'elevenlabs', key: KEY });
  assert.equal(res?.kind, 'API_KEY_RESULT');
  assert.equal(res?.kind === 'API_KEY_RESULT' && res.ok, false);
  // Chrome/Edge build: the storage-error wording, which promises no update.
  assert.equal(
    res?.kind === 'API_KEY_RESULT' && !res.ok && res.error,
    'Sorry, your browser couldn’t store your API key securely, so we didn’t save it. Please try again. If this keeps happening, try restarting your browser.',
  );
  assert.equal('elevenLabsApiKey' in mockLocal.data, false);
  assert.ok(!JSON.stringify(mockLocal.data).includes(KEY));
  assert.equal(await getApiKeyRemoved('elevenlabs'), null);
});

test('worker: when consent goes, it clears session tokens and the key store', async () => {
  resetMockBrowser();
  const store = fakeKeyStore();
  setKeyStoreForTests(store);
  await loadWorker();
  await setElevenLabsFirebaseToken('firebase-token');
  await setApiKey('elevenlabs', KEY);
  assert.notEqual(store.key, null);

  mockLocal.data = {};
  for (const fn of onChanged) fn({ consent: { newValue: undefined } }, 'local');
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(mockSession.data, {});
  assert.equal(store.key, null);
});

test('worker: with a Safari-update notice, API_KEY_STATUS probes whether Safari can store the key now', async () => {
  resetMockBrowser();
  await loadWorker();
  mockLocal.data['elevenLabsApiKeyRemoved'] = 'safari-update';

  // Not updated yet: the key store still fails.
  const old = fakeKeyStore({ failSave: true });
  setKeyStoreForTests(old);
  const before = await send({ kind: 'API_KEY_STATUS', provider: 'elevenlabs' });
  assert.equal(before?.kind === 'API_KEY_STATUS' && before.canStoreNow, false);
  assert.equal(old.probes, 1);

  // Updated: the probe succeeds and leaves no key behind.
  const updated = fakeKeyStore();
  setKeyStoreForTests(updated);
  const after = await send({ kind: 'API_KEY_STATUS', provider: 'elevenlabs' });
  assert.equal(after?.kind === 'API_KEY_STATUS' && after.canStoreNow, true);
  assert.equal(updated.probes, 1);
  assert.equal(updated.key, null);
  assert.equal(updated.saves, 0);
});

test('worker: no probe without a Safari-update notice, and none without consent', async () => {
  resetMockBrowser();
  await loadWorker();
  const store = fakeKeyStore();
  setKeyStoreForTests(store);
  mockLocal.data['leonardoApiKeyRemoved'] = 'storage-error';
  await send({ kind: 'API_KEY_STATUS', provider: 'leonardo' });
  assert.equal(store.probes, 0);

  resetMockBrowser({ consent: false });
  mockLocal.data['leonardoApiKeyRemoved'] = 'safari-update';
  assert.equal(await canStoreApiKeyNow(), false);
  assert.equal(store.probes, 0);
});

// ── What the options page shows when a key can't be verified ──

const GENERIC_CHECK_FAILURE = 'We couldn’t check your key right now. Please try again in a moment.';

async function saveError(provider: 'elevenlabs' | 'leonardo'): Promise<string | false | undefined> {
  const res = await send({ kind: 'API_KEY_SAVE', provider, key: KEY });
  assert.equal(res?.kind, 'API_KEY_RESULT');
  return res?.kind === 'API_KEY_RESULT' && !res.ok && res.error;
}

test('worker: an ElevenLabs 400 invalid_api_key shows the rejected-key advice and stores nothing', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore());
  await loadWorker();
  stubFetch({ detail: { code: 'invalid_api_key', status: 'invalid_api_key', message: 'API key is invalid.' } }, 400);

  const error = await saveError('elevenlabs');
  assert.ok(typeof error === 'string' && error.startsWith('ElevenLabs rejected the API key'), String(error));
  assert.equal('elevenLabsApiKey' in mockLocal.data, false);
});

test('worker: a key check that fails for other reasons shows one friendly line, never the internal error', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore());
  await loadWorker();
  const cases: [provider: 'elevenlabs' | 'leonardo', body: unknown, status: number][] = [
    ['elevenlabs', { detail: { status: 'bad_request' } }, 400], // was "elevenlabs subscription fetch failed: 400"
    ['elevenlabs', {}, 200], // ShapeError
    ['elevenlabs', {}, 429], // RateLimitError
    ['leonardo', {}, 500], // was "leonardo /me fetch failed: 500"
    ['leonardo', { user_details: [] }, 200], // ShapeError
  ];
  for (const [provider, body, status] of cases) {
    stubFetch(body, status);
    assert.equal(await saveError(provider), GENERIC_CHECK_FAILURE, `${provider} ${status}`);
  }
  g.fetch = async () => { throw new TypeError('Failed to fetch'); };
  assert.equal(await saveError('elevenlabs'), GENERIC_CHECK_FAILURE);
});

test('worker: a Leonardo 401 keeps its rejected-key advice', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore());
  await loadWorker();
  stubFetch({}, 401);

  const error = await saveError('leonardo');
  assert.ok(typeof error === 'string' && error.startsWith('Leonardo rejected the API key'), String(error));
});

// ── A key store that never answers (Safari's worker, Dec 2026) ──

test('worker: a save stuck in the key store answers with the storage error, stores nothing, and a later status check still answers', async () => {
  resetMockBrowser();
  setKeyStoreForTests(fakeKeyStore({ hang: ['load', 'save'] }));
  await loadWorker();
  stubFetch({ character_count: 1, character_limit: 10 });
  setSecretStepTimeoutForTests(20);
  try {
    assert.equal(
      await saveError('elevenlabs'),
      'Sorry, your browser couldn’t store your API key securely, so we didn’t save it. Please try again. If this keeps happening, try restarting your browser.',
    );
    assert.equal('elevenLabsApiKey' in mockLocal.data, false);
    assert.ok(!JSON.stringify(mockLocal.data).includes(KEY));

    // A later status check reads the same stalled key store and still answers.
    mockLocal.data['elevenLabsApiKey'] = { v: 1, iv: 'aXY=', data: 'eA==' };
    assert.deepEqual(await send({ kind: 'API_KEY_STATUS', provider: 'elevenlabs' }), {
      kind: 'API_KEY_STATUS',
      saved: false,
      removed: null,
      canStoreNow: false,
    });

    // Recovery in the same worker (the shared creation promise was cleared) is
    // covered in storage-secrets.test.ts; a successful save here would start a
    // poll that outlives the test.
  } finally {
    setSecretStepTimeoutForTests(5_000);
  }
});
