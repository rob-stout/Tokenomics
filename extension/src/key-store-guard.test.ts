import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { cryptoKeysDeadlockHere, scriptContext } from './background-context';
import {
  decryptSecret,
  encryptSecret,
  keyStoreFailure,
  KeyStoreBlockedError,
  memoryArea,
  migrateStoredSecrets,
  refuseCryptoKeysWhen,
  removedFlagKey,
  type KeyStore,
} from './secrets';
import { fakeKeyStore } from './__mocks__/key-store';

const KEY = 'sk_live_1234567890abcdef';
const MIGRATE_KEYS = {
  capturedTokens: ['elevenLabsFirebaseToken'],
  apiKeys: ['elevenLabsApiKey', 'leonardoApiKey'],
  consentKey: 'consent',
};
const CONSENT = { version: 2, grantedAt: 1 };

// ── Fake global scopes ─────────────────────────────────────

/** Stand-ins for a worker's and a page's global object. */
class FakeServiceWorkerGlobalScope {
  ServiceWorkerGlobalScope = FakeServiceWorkerGlobalScope;
}
const workerScope = new FakeServiceWorkerGlobalScope();
const pageScope = { document: {}, ServiceWorkerGlobalScope: FakeServiceWorkerGlobalScope };

/** Counts every call that reaches the real store, which must be none while blocked. */
function spyStore(inner: KeyStore = fakeKeyStore()): KeyStore & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    load: (signal) => (calls.push('load'), inner.load(signal)),
    save: (key, signal) => (calls.push('save'), inner.save(key, signal)),
    remove: () => (calls.push('remove'), inner.remove()),
    probe: () => (calls.push('probe'), inner.probe()),
  };
}

// ── Context detection ──────────────────────────────────────

test('context: a service worker scope, a page and node are told apart', () => {
  assert.equal(scriptContext(workerScope), 'service_worker');
  // A page can see the constructor (Safari exposes it) but isn't an instance.
  assert.equal(scriptContext(pageScope), 'page');
  assert.equal(scriptContext({}), 'other');
  assert.equal(scriptContext(), 'other');
});

test('context: CryptoKeys deadlock only in a Safari build running as a service worker', () => {
  assert.equal(cryptoKeysDeadlockHere(true, workerScope), true);
  assert.equal(cryptoKeysDeadlockHere(true, pageScope), false);
  // Chrome and Edge workers store CryptoKeys fine.
  assert.equal(cryptoKeysDeadlockHere(false, workerScope), false);
});

// ── The guard ──────────────────────────────────────────────

test('guard: while blocked, load and save fail at once and never reach IndexedDB', async () => {
  const inner = spyStore();
  const store = refuseCryptoKeysWhen(() => true, inner);
  await assert.rejects(store.load(), KeyStoreBlockedError);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  await assert.rejects(store.save(key), KeyStoreBlockedError);
  assert.equal(await store.probe(), false);
  assert.deepEqual(inner.calls, []);
});

test('guard: deleting the key store still works while blocked (it stores no CryptoKey)', async () => {
  const inner = spyStore();
  await refuseCryptoKeysWhen(() => true, inner).remove();
  assert.deepEqual(inner.calls, ['remove']);
});

test('guard: not blocked, every call goes to the real store', async () => {
  const inner = spyStore();
  const store = refuseCryptoKeysWhen(() => false, inner);
  const enc = await encryptSecret(KEY, store);
  assert.equal(await decryptSecret(enc, store), KEY);
  assert.equal(await store.probe(), true);
  assert.ok(inner.calls.includes('save') && inner.calls.includes('load') && inner.calls.includes('probe'));
});

test('guard: checked on every call, so it follows the context it runs in', async () => {
  let blocked = true;
  const store = refuseCryptoKeysWhen(() => blocked, fakeKeyStore());
  await assert.rejects(encryptSecret(KEY, store), KeyStoreBlockedError);
  blocked = false;
  assert.equal(await decryptSecret(await encryptSecret(KEY, store), store), KEY);
});

test('guard: a refused save is a storage error, never the Safari-update case', async () => {
  const store = refuseCryptoKeysWhen(() => true, fakeKeyStore());
  const err = await encryptSecret(KEY, store).then(
    () => null,
    (e: unknown) => e,
  );
  assert.ok(err instanceof KeyStoreBlockedError);
  assert.equal(keyStoreFailure(err, true), 'storage-error');
});

test('guard: a refused read is "no key" and never throws', async () => {
  const open = fakeKeyStore();
  const enc = await encryptSecret(KEY, open);
  const inner = spyStore(open);
  assert.equal(await decryptSecret(enc, refuseCryptoKeysWhen(() => true, inner)), null);
  assert.deepEqual(inner.calls, []);
});

test('guard: the start-up migration never touches IndexedDB and keeps no plaintext', async () => {
  const local = memoryArea();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY, leonardoApiKey: 'leo_key' });
  const inner = spyStore();
  await migrateStoredSecrets(local, refuseCryptoKeysWhen(() => true, inner), MIGRATE_KEYS, true);
  assert.deepEqual(inner.calls, []);
  assert.deepEqual(
    await local.get(['elevenLabsApiKey', 'leonardoApiKey', removedFlagKey('elevenLabsApiKey'), removedFlagKey('leonardoApiKey')]),
    { elevenLabsApiKeyRemoved: 'storage-error', leonardoApiKeyRemoved: 'storage-error' },
  );
});
