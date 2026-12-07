import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
  memoryArea,
  migrateStoredSecrets,
  migrationAttemptsKey,
  keyStoreFailure,
  removedFlagKey,
  setSecretStepTimeoutForTests,
  type KeyStore,
} from './secrets';
import { fakeKeyStore } from './__mocks__/key-store';
import { TimeoutError } from './timeout';

const KEY = 'sk_live_1234567890abcdef';
const MIGRATE_KEYS = {
  capturedTokens: ['elevenLabsFirebaseToken', 'leonardoIdToken', 'leonardoUserSub'],
  apiKeys: ['elevenLabsApiKey', 'leonardoApiKey'],
  consentKey: 'consent',
};
// Any stored consent record, even an older version: the migration runs during the re-ask.
const CONSENT = { version: 2, grantedAt: 1 };

test('secrets: an API key round-trips through encryption', async () => {
  const store = fakeKeyStore();
  const enc = await encryptSecret(KEY, store);
  assert.ok(isEncryptedSecret(enc));
  assert.equal(await decryptSecret(enc, store), KEY);
});

test('secrets: the stored record does not contain the key, and the CryptoKey is non-extractable', async () => {
  const store = fakeKeyStore();
  const enc = await encryptSecret(KEY, store);
  const serialized = JSON.stringify(enc);
  assert.ok(!serialized.includes(KEY));
  assert.ok(!serialized.includes(Buffer.from(KEY).toString('base64')));
  assert.equal(store.key?.extractable, false);
  await assert.rejects(crypto.subtle.exportKey('raw', store.key as CryptoKey));
});

test('secrets: each encryption uses a fresh IV and one key', async () => {
  const store = fakeKeyStore();
  const [a, b] = await Promise.all([encryptSecret(KEY, store), encryptSecret(KEY, store)]);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.data, b.data);
  // Concurrent first-time saves must not create two keys (one would orphan the other's ciphertext).
  assert.equal(store.saves, 1);
  assert.equal(await decryptSecret(a, store), KEY);
  assert.equal(await decryptSecret(b, store), KEY);
});

test('secrets: decryption failures read as "no key" and never throw', async () => {
  const store = fakeKeyStore();
  const enc = await encryptSecret(KEY, store);

  // Damaged ciphertext (GCM tag check fails).
  const flipped = { ...enc, data: Buffer.from(Buffer.from(enc.data, 'base64').map((b, i) => (i === 0 ? b ^ 1 : b))).toString('base64') };
  assert.equal(await decryptSecret(flipped, store), null);
  // Not base64 at all.
  assert.equal(await decryptSecret({ ...enc, iv: '%%%' }, store), null);
  // Not an encrypted record.
  assert.equal(await decryptSecret({ hello: 1 }, store), null);
  assert.equal(await decryptSecret(KEY, store), null);
  // A different key (IndexedDB cleared and a new key made since).
  const other = fakeKeyStore();
  await encryptSecret('x', other);
  assert.equal(await decryptSecret(enc, other), null);
  // Key store emptied.
  await store.remove();
  assert.equal(await decryptSecret(enc, store), null);
  // Key store that throws on read.
  const broken: KeyStore = { load: async () => { throw new Error('idb gone'); }, save: async () => undefined, remove: async () => undefined, probe: async () => false };
  assert.equal(await decryptSecret(enc, broken), null);
});

test('secrets: encryption fails (and returns nothing to store) when the key cannot be saved', async () => {
  await assert.rejects(encryptSecret(KEY, fakeKeyStore({ failSave: true })));
});

test('migration: drops captured tokens from disk and encrypts plaintext keys in place', async () => {
  const local = memoryArea();
  const store = fakeKeyStore();
  await local.set({
    consent: CONSENT,
    elevenLabsFirebaseToken: 'firebase-token',
    leonardoIdToken: 'id-token',
    leonardoUserSub: 'sub',
    elevenLabsApiKey: KEY,
    leonardoApiKey: 'leo_key',
    claudeSnapshot: { pct: 1 },
  });
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);

  const after = await local.get(['elevenLabsFirebaseToken', 'leonardoIdToken', 'leonardoUserSub', 'elevenLabsApiKey', 'leonardoApiKey', 'claudeSnapshot']);
  assert.equal('elevenLabsFirebaseToken' in after, false);
  assert.equal('leonardoIdToken' in after, false);
  assert.equal('leonardoUserSub' in after, false);
  assert.ok(isEncryptedSecret(after['elevenLabsApiKey']));
  assert.ok(!JSON.stringify(after).includes(KEY));
  assert.equal(await decryptSecret(after['elevenLabsApiKey'], store), KEY);
  assert.equal(await decryptSecret(after['leonardoApiKey'], store), 'leo_key');
  assert.deepEqual(after['claudeSnapshot'], { pct: 1 });
});

test('migration: running again changes nothing (idempotent)', async () => {
  const local = memoryArea();
  const store = fakeKeyStore();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  const first = (await local.get('elevenLabsApiKey'))['elevenLabsApiKey'];
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  const second = (await local.get('elevenLabsApiKey'))['elevenLabsApiKey'];
  assert.deepEqual(second, first);
  assert.equal(store.saves, 1);
  assert.equal(await decryptSecret(second, store), KEY);
});

test('migration: interrupted after one key, the next run finishes with the same CryptoKey', async () => {
  const local = memoryArea();
  const store = fakeKeyStore();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY, leonardoApiKey: 'leo_key' });
  // Simulate the worker dying after the second write began: the first key is
  // encrypted, the second is still plaintext.
  const realSet = local.set;
  let writes = 0;
  local.set = async (items) => {
    writes += 1;
    if (writes === 2) throw new Error('worker stopped');
    return realSet(items);
  };
  await assert.rejects(migrateStoredSecrets(local, store, MIGRATE_KEYS));
  local.set = realSet;
  const mid = await local.get(['elevenLabsApiKey', 'leonardoApiKey']);
  assert.ok(isEncryptedSecret(mid['elevenLabsApiKey']));
  assert.equal(mid['leonardoApiKey'], 'leo_key');

  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  const done = await local.get(['elevenLabsApiKey', 'leonardoApiKey']);
  assert.equal(await decryptSecret(done['elevenLabsApiKey'], store), KEY);
  assert.equal(await decryptSecret(done['leonardoApiKey'], store), 'leo_key');
});

test('migration: if the key cannot be stored, the plaintext key is deleted and flagged, never kept', async () => {
  const local = memoryArea();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY, leonardoApiKey: 'leo_key', elevenLabsFirebaseToken: 't' });
  await migrateStoredSecrets(local, fakeKeyStore({ failSave: true }), MIGRATE_KEYS);
  const after = await local.get([
    'elevenLabsApiKey',
    'leonardoApiKey',
    'elevenLabsFirebaseToken',
    removedFlagKey('elevenLabsApiKey'),
    removedFlagKey('leonardoApiKey'),
  ]);
  // Not the Safari build: a storage error, with no promise that an update helps.
  assert.deepEqual(after, { elevenLabsApiKeyRemoved: 'storage-error', leonardoApiKeyRemoved: 'storage-error' });
});

test('migration: nothing to migrate creates no key', async () => {
  const local = memoryArea();
  const store = fakeKeyStore();
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  assert.equal(store.saves, 0);
});

/** A key store that runs `during` while the migration is encrypting (before the key is saved). */
function storeWithInterruption(during: () => Promise<void>) {
  const store = fakeKeyStore();
  const realLoad = store.load;
  let fired = false;
  store.load = async () => {
    if (!fired) {
      fired = true;
      await during();
    }
    return realLoad();
  };
  return store;
}

test('migration race: a revoke during encryption leaves no ciphertext and no key', async () => {
  const local = memoryArea();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
  // "Stop reading and delete my data": storage cleared, key store removed (before the key exists).
  const store = storeWithInterruption(async () => {
    await local.clear();
    await store.remove();
  });
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  assert.deepEqual(await local.get(['elevenLabsApiKey', 'consent']), {});
  assert.equal(store.key, null);
});

test('migration race: a key removed during encryption stays removed', async () => {
  const local = memoryArea();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
  const store = storeWithInterruption(() => local.remove('elevenLabsApiKey'));
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  assert.deepEqual(await local.get('elevenLabsApiKey'), {});
});

test('migration race: a key saved during encryption is not overwritten by the old one', async () => {
  const local = memoryArea();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
  const fresh = { v: 1, iv: 'aXY=', data: 'bmV3' };
  const store = storeWithInterruption(() => local.set({ elevenLabsApiKey: fresh }));
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  assert.deepEqual((await local.get('elevenLabsApiKey'))['elevenLabsApiKey'], fresh);
});

test('migration race: a key that cannot be encrypted is not deleted if the user replaced it meanwhile', async () => {
  const local = memoryArea();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
  const store = fakeKeyStore({ failSave: true });
  store.load = async () => {
    await local.set({ elevenLabsApiKey: 'replaced' });
    return null;
  };
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  assert.deepEqual(await local.get(['elevenLabsApiKey', removedFlagKey('elevenLabsApiKey')]), { elevenLabsApiKey: 'replaced' });
});

test('key store failure: only the Safari build with DataCloneError is told to update', () => {
  const dataClone = new DOMException('Cannot store CryptoKey', 'DataCloneError');
  assert.equal(keyStoreFailure(dataClone, true), 'safari-update');
  // Chrome / Edge: same error name, but no known browser update fixes it.
  assert.equal(keyStoreFailure(dataClone, false), 'storage-error');
  // Safari, some other failure (quota, IndexedDB unavailable).
  assert.equal(keyStoreFailure(new DOMException('full', 'QuotaExceededError'), true), 'storage-error');
  assert.equal(keyStoreFailure(new Error('DataCloneError'), true), 'storage-error');
  assert.equal(keyStoreFailure(undefined, true), 'storage-error');
});

test('migration: on the Safari build the removed-key flag records that an update fixes it', async () => {
  const local = memoryArea();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
  await migrateStoredSecrets(local, fakeKeyStore({ failSave: true }), MIGRATE_KEYS, true);
  assert.deepEqual(await local.get(['elevenLabsApiKey', removedFlagKey('elevenLabsApiKey')]), {
    elevenLabsApiKeyRemoved: 'safari-update',
  });
});

test('migration: with no consent record, a plaintext key is deleted without creating a key store', async () => {
  const local = memoryArea();
  const store = fakeKeyStore();
  await local.set({ elevenLabsApiKey: KEY, leonardoApiKey: { v: 1, iv: 'aXY=', data: 'eA==' } });
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  assert.deepEqual(await local.get(['elevenLabsApiKey', removedFlagKey('elevenLabsApiKey')]), {});
  assert.equal(store.saves, 0);
  assert.equal(store.key, null);
});

/** Makes a revoke (storage cleared, key store removed) land just before the next write of `key`. */
function revokeBeforeWriteOf(local: ReturnType<typeof memoryArea>, key: string, store: { remove(): Promise<void> }) {
  const realSet = local.set;
  local.set = async (items) => {
    if (key in items) {
      local.set = realSet;
      await local.clear();
      await store.remove();
    }
    await realSet(items);
  };
}

test('migration race: ciphertext written just after a revoke is removed again', async () => {
  const local = memoryArea();
  const store = fakeKeyStore();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
  revokeBeforeWriteOf(local, 'elevenLabsApiKey', store);
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  assert.deepEqual(await local.get(['elevenLabsApiKey', 'consent']), {});
  assert.equal(store.key, null);
});

test('migration race: a removed-key flag written just after a revoke is removed again', async () => {
  const local = memoryArea();
  const store = fakeKeyStore({ failSave: true });
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
  revokeBeforeWriteOf(local, removedFlagKey('elevenLabsApiKey'), store);
  await migrateStoredSecrets(local, store, MIGRATE_KEYS);
  assert.deepEqual(await local.get(['elevenLabsApiKey', removedFlagKey('elevenLabsApiKey'), 'consent']), {});
});

// ── Time limits (Safari's worker left a key save waiting forever, Dec 2026) ──

/** Runs `run` with a 20 ms step limit, so stalled steps fail fast. */
async function withShortLimit(run: () => Promise<void>): Promise<void> {
  setSecretStepTimeoutForTests(20);
  try {
    await run();
  } finally {
    setSecretStepTimeoutForTests(5_000);
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('time limit: a key store that never answers fails the save, and the next save works', async () => {
  await withShortLimit(async () => {
    const stalled = fakeKeyStore({ hang: ['load'] });
    await assert.rejects(encryptSecret(KEY, stalled), TimeoutError);
    // The shared "one creation at a time" promise was cleared, not left stuck.
    const store = fakeKeyStore();
    const enc = await encryptSecret(KEY, store);
    assert.equal(await decryptSecret(enc, store), KEY);
  });
});

test('time limit: a key save that never commits is rolled back, never lands later', async () => {
  await withShortLimit(async () => {
    const store = fakeKeyStore({ hang: ['save'] });
    await assert.rejects(encryptSecret(KEY, store), TimeoutError);
    assert.equal(store.aborted, 1);
    await pause(50);
    assert.equal(store.key, null);
    assert.equal(store.saves, 0);
    // Once the store works again, a retry creates and saves one key.
    store.hang.clear();
    const enc = await encryptSecret(KEY, store);
    assert.equal(store.saves, 1);
    assert.equal(await decryptSecret(enc, store), KEY);
  });
});

test('time limit: if generateKey never settles the save fails and nothing is stored', async () => {
  const subtle = crypto.subtle as { generateKey: SubtleCrypto['generateKey'] };
  const real = subtle.generateKey;
  let release: (() => void) | null = null;
  subtle.generateKey = (() =>
    new Promise((resolve) => {
      release = () => resolve(real.call(crypto.subtle, { name: 'AES-GCM', length: 256 } as AesKeyGenParams, false, ['encrypt', 'decrypt']));
    })) as SubtleCrypto['generateKey'];
  try {
    await withShortLimit(async () => {
      const store = fakeKeyStore();
      await assert.rejects(encryptSecret(KEY, store), (err: unknown) => err instanceof TimeoutError && err.step === 'generate encryption key');
      // The stalled call finishing late must not save a key behind our back.
      (release as (() => void) | null)?.();
      await pause(30);
      assert.equal(store.key, null);
      assert.equal(store.saves, 0);
    });
  } finally {
    subtle.generateKey = real;
  }
  const store = fakeKeyStore();
  assert.equal(await decryptSecret(await encryptSecret(KEY, store), store), KEY);
});

test('time limit: a decrypt whose key store never answers reads as "no key"', async () => {
  const store = fakeKeyStore();
  const enc = await encryptSecret(KEY, store);
  store.hang.add('load');
  await withShortLimit(async () => {
    assert.equal(await decryptSecret(enc, store), null);
  });
});

test('time limit: a timeout is a storage error, never the Safari-update case', () => {
  assert.equal(keyStoreFailure(new TimeoutError('save encryption key', 5_000), true), 'storage-error');
});

test('time limit: a migration that times out keeps the key and tries again at the next start, three starts in all', async () => {
  await withShortLimit(async () => {
    const local = memoryArea();
    const store = fakeKeyStore({ hang: ['save'] });
    await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
    const state = () =>
      local.get(['elevenLabsApiKey', migrationAttemptsKey('elevenLabsApiKey'), removedFlagKey('elevenLabsApiKey')]);
    // Starts 1 and 2: the plaintext key stays (still usable) and the attempt is counted.
    await migrateStoredSecrets(local, store, MIGRATE_KEYS, true);
    assert.deepEqual(await state(), { elevenLabsApiKey: KEY, elevenLabsApiKeyMigrationAttempts: 1 });
    await migrateStoredSecrets(local, store, MIGRATE_KEYS, true);
    assert.deepEqual(await state(), { elevenLabsApiKey: KEY, elevenLabsApiKeyMigrationAttempts: 2 });
    // Start 3 times out too: deleted and flagged as a storage error, counter gone.
    await migrateStoredSecrets(local, store, MIGRATE_KEYS, true);
    assert.deepEqual(await state(), { elevenLabsApiKeyRemoved: 'storage-error' });
    assert.equal(store.saves, 0);
  });
});

test('time limit: a migration that timed out once encrypts the key on the next start and drops the counter', async () => {
  await withShortLimit(async () => {
    const local = memoryArea();
    const store = fakeKeyStore({ hang: ['load'] });
    await local.set({ consent: CONSENT, leonardoApiKey: 'leo_key' });
    await migrateStoredSecrets(local, store, MIGRATE_KEYS);
    assert.equal((await local.get('leonardoApiKey'))['leonardoApiKey'], 'leo_key');
    store.hang.clear();
    await migrateStoredSecrets(local, store, MIGRATE_KEYS);
    const after = await local.get(['leonardoApiKey', migrationAttemptsKey('leonardoApiKey')]);
    assert.deepEqual(Object.keys(after), ['leonardoApiKey']);
    assert.equal(await decryptSecret(after['leonardoApiKey'], store), 'leo_key');
  });
});

test('migration: a definite storage failure deletes at once, even with attempts left', async () => {
  const local = memoryArea();
  await local.set({ consent: CONSENT, elevenLabsApiKey: KEY, [migrationAttemptsKey('elevenLabsApiKey')]: 1 });
  await migrateStoredSecrets(local, fakeKeyStore({ failSave: true }), MIGRATE_KEYS, true);
  assert.deepEqual(
    await local.get(['elevenLabsApiKey', migrationAttemptsKey('elevenLabsApiKey'), removedFlagKey('elevenLabsApiKey')]),
    { elevenLabsApiKeyRemoved: 'safari-update' },
  );
});

test('migration: a leftover attempt counter goes once the key was saved or removed', async () => {
  const local = memoryArea();
  await local.set({ consent: CONSENT, [migrationAttemptsKey('elevenLabsApiKey')]: 2 });
  await migrateStoredSecrets(local, fakeKeyStore(), MIGRATE_KEYS);
  assert.deepEqual(await local.get(migrationAttemptsKey('elevenLabsApiKey')), {});
});

test('time limit: a revoke while a timed-out attempt is counted leaves nothing behind', async () => {
  await withShortLimit(async () => {
    const local = memoryArea();
    const store = fakeKeyStore({ hang: ['save'] });
    await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
    revokeBeforeWriteOf(local, migrationAttemptsKey('elevenLabsApiKey'), store);
    await migrateStoredSecrets(local, store, MIGRATE_KEYS);
    assert.deepEqual(await local.get(['elevenLabsApiKey', migrationAttemptsKey('elevenLabsApiKey'), 'consent']), {});
  });
});

test('time limit: a revoke during the migration still finishes when the key store never deletes', async () => {
  await withShortLimit(async () => {
    const local = memoryArea();
    await local.set({ consent: CONSENT, elevenLabsApiKey: KEY });
    const store = storeWithInterruption(async () => {
      await local.clear();
    });
    store.hang.add('remove');
    await migrateStoredSecrets(local, store, MIGRATE_KEYS);
    assert.deepEqual(await local.get(['elevenLabsApiKey', 'consent']), {});
  });
});
