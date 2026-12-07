// Must be imported before storage.ts: the polyfill picks up this `browser` once.
import { mockLocal, mockSession, resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { fakeKeyStore } from './__mocks__/key-store';
import {
  clearSecrets,
  getApiKey,
  getApiKeyRemoved,
  getElevenLabsFirebaseToken,
  getLeonardoCredentials,
  migrateSecrets,
  removeApiKey,
  revokeConsentAndClear,
  setApiKey,
  setElevenLabsFirebaseToken,
  setKeyStoreForTests,
  setLeonardoCredentials,
} from './storage';
import { isEncryptedSecret, setSecretStepTimeoutForTests } from './secrets';
import { TimeoutError } from './timeout';

const KEY = 'sk_live_1234567890abcdef';

function setup(options: { consent?: boolean; session?: boolean; failSave?: boolean } = {}) {
  resetMockBrowser(options);
  const store = fakeKeyStore({ failSave: options.failSave });
  setKeyStoreForTests(store);
  return store;
}

test('storage: captured tokens go to session storage and never to storage.local', async () => {
  setup();
  await setElevenLabsFirebaseToken('firebase-token');
  await setLeonardoCredentials('id-token', 'sub-123');

  assert.equal(await getElevenLabsFirebaseToken(), 'firebase-token');
  assert.deepEqual(await getLeonardoCredentials(), { idToken: 'id-token', userSub: 'sub-123' });
  const disk = JSON.stringify(mockLocal.data);
  assert.ok(!disk.includes('firebase-token') && !disk.includes('id-token') && !disk.includes('sub-123'));
  assert.equal(mockSession.data['elevenLabsFirebaseToken'], 'firebase-token');
});

test('storage: without storage.session, tokens fall back to memory, not disk', async () => {
  setup({ session: false });
  await setElevenLabsFirebaseToken('firebase-token');
  assert.equal(await getElevenLabsFirebaseToken(), 'firebase-token');
  assert.ok(!JSON.stringify(mockLocal.data).includes('firebase-token'));
  // The revoke path empties the fallback too.
  await clearSecrets();
  assert.equal(await getElevenLabsFirebaseToken(), null);
});

test('storage: an API key is stored encrypted and read back', async () => {
  setup();
  await setApiKey('elevenlabs', KEY);
  const raw = mockLocal.data['elevenLabsApiKey'];
  assert.ok(isEncryptedSecret(raw));
  assert.ok(!JSON.stringify(mockLocal.data).includes(KEY));
  assert.equal(await getApiKey('elevenlabs'), KEY);
});

test('storage: saving a key drops the captured session token', async () => {
  setup();
  await setLeonardoCredentials('id-token', 'sub-123');
  await setApiKey('leonardo', 'leo_key');
  assert.equal(await getLeonardoCredentials(), null);
});

test('storage: a key that no longer decrypts reads as not set, and is not rewritten', async () => {
  const store = setup();
  await setApiKey('elevenlabs', KEY);
  const before = mockLocal.data['elevenLabsApiKey'];
  await store.remove(); // IndexedDB cleared / key lost
  assert.equal(await getApiKey('elevenlabs'), null);
  assert.deepEqual(mockLocal.data['elevenLabsApiKey'], before);
  assert.ok(!JSON.stringify(mockLocal.data).includes(KEY));
});

test('storage: if encryption is unavailable, saving a key throws and stores nothing', async () => {
  setup({ failSave: true });
  await assert.rejects(setApiKey('elevenlabs', KEY));
  assert.equal('elevenLabsApiKey' in mockLocal.data, false);
  assert.ok(!JSON.stringify(mockLocal.data).includes(KEY));
});

test('storage: removeApiKey deletes the ciphertext', async () => {
  setup();
  await setApiKey('elevenlabs', KEY);
  await removeApiKey('elevenlabs');
  assert.equal('elevenLabsApiKey' in mockLocal.data, false);
  assert.equal(await getApiKey('elevenlabs'), null);
});

test('storage: nothing secret is stored before consent', async () => {
  const store = setup({ consent: false });
  await setElevenLabsFirebaseToken('firebase-token');
  await setLeonardoCredentials('id-token', 'sub-123');
  // setApiKey is only reached after the worker's consent check; still, it must not write.
  await setApiKey('elevenlabs', KEY);
  assert.deepEqual(mockSession.data, {});
  assert.equal('elevenLabsApiKey' in mockLocal.data, false);
  // Migration with nothing on disk creates no key either.
  await migrateSecrets();
  assert.deepEqual(mockLocal.data, {});
  assert.equal(store.saves, 0);
  assert.equal(store.key, null);
});

test('storage: before consent, no key is created by the migration of an empty profile', async () => {
  const store = setup({ consent: false });
  await migrateSecrets();
  assert.equal(store.saves, 0);
  assert.equal(store.key, null);
});

test('storage: "Stop reading and delete my data" wipes session tokens, the key store and the ciphertext', async () => {
  const store = setup();
  await setElevenLabsFirebaseToken('firebase-token');
  await setLeonardoCredentials('id-token', 'sub-123');
  await setApiKey('elevenlabs', KEY);
  assert.notEqual(store.key, null);

  await revokeConsentAndClear();

  assert.deepEqual(mockLocal.data, {});
  assert.deepEqual(mockSession.data, {});
  assert.equal(store.key, null);
  assert.equal(await getElevenLabsFirebaseToken(), null);
  assert.equal(await getApiKey('elevenlabs'), null);
});

test('storage: start-up migration moves plaintext secrets off disk', async () => {
  const store = setup();
  Object.assign(mockLocal.data, {
    elevenLabsFirebaseToken: 'firebase-token',
    leonardoIdToken: 'id-token',
    leonardoUserSub: 'sub-123',
    leonardoApiKey: 'leo_key',
  });
  await migrateSecrets();
  const disk = JSON.stringify(mockLocal.data);
  assert.ok(!disk.includes('firebase-token') && !disk.includes('id-token') && !disk.includes('leo_key'));
  assert.equal(await getApiKey('leonardo'), 'leo_key');
  assert.equal(store.saves, 1);
  // A second start is a no-op.
  const snapshot = JSON.stringify(mockLocal.data);
  await migrateSecrets();
  assert.equal(JSON.stringify(mockLocal.data), snapshot);
});

test('storage: an unmigrated plaintext key is still usable until the migration runs', async () => {
  setup();
  mockLocal.data['elevenLabsApiKey'] = KEY;
  assert.equal(await getApiKey('elevenlabs'), KEY);
});

test('storage: a plaintext key that cannot be encrypted is deleted and flagged until a key is saved', async () => {
  const store = setup({ failSave: true });
  mockLocal.data['elevenLabsApiKey'] = KEY;
  await migrateSecrets(true);
  assert.ok(!JSON.stringify(mockLocal.data).includes(KEY));
  assert.equal(await getApiKey('elevenlabs'), null);
  assert.equal(await getApiKeyRemoved('elevenlabs'), 'safari-update');
  assert.equal(await getApiKeyRemoved('leonardo'), null);

  // The browser was updated: saving works and the notice goes.
  setKeyStoreForTests(fakeKeyStore());
  await setApiKey('elevenlabs', KEY);
  assert.equal(await getApiKeyRemoved('elevenlabs'), null);
  assert.equal(store.saves, 0);
});

test('storage: "Stop reading and delete my data" clears the removed-key notice', async () => {
  setup({ failSave: true });
  mockLocal.data['leonardoApiKey'] = 'leo_key';
  await migrateSecrets();
  assert.equal(await getApiKeyRemoved('leonardo'), 'storage-error');
  await revokeConsentAndClear();
  assert.equal(await getApiKeyRemoved('leonardo'), null);
});

test('storage: a revoke while a key is being saved leaves no ciphertext and no orphan key', async () => {
  const store = setup();
  const realLoad = store.load;
  store.load = async () => {
    await revokeConsentAndClear();
    return realLoad();
  };
  await setApiKey('elevenlabs', KEY);
  assert.deepEqual(mockLocal.data, {});
  assert.equal(store.key, null);
});

test('storage: a revoke while the migration encrypts leaves no ciphertext and no orphan key', async () => {
  const store = setup();
  mockLocal.data['leonardoApiKey'] = 'leo_key';
  const realLoad = store.load;
  store.load = async () => {
    await revokeConsentAndClear();
    return realLoad();
  };
  await migrateSecrets();
  assert.deepEqual(mockLocal.data, {});
  assert.equal(store.key, null);
});

test('storage: under stale v2 consent the migration still encrypts a plaintext key, and it reads back once v3 is agreed', async () => {
  const store = setup();
  mockLocal.data['consent'] = { version: 2, grantedAt: 1 };
  mockLocal.data['elevenLabsApiKey'] = KEY;
  await migrateSecrets();
  assert.ok(isEncryptedSecret(mockLocal.data['elevenLabsApiKey']));
  assert.ok(!JSON.stringify(mockLocal.data).includes(KEY));
  assert.equal(store.saves, 1);
  mockLocal.data['consent'] = { version: Number.MAX_SAFE_INTEGER, grantedAt: 2 };
  assert.equal(await getApiKey('elevenlabs'), KEY);
});

test('storage: Remove dismisses the removed-key notice', async () => {
  setup({ failSave: true });
  mockLocal.data['elevenLabsApiKey'] = KEY;
  await migrateSecrets(true);
  assert.equal(await getApiKeyRemoved('elevenlabs'), 'safari-update');
  await removeApiKey('elevenlabs');
  assert.equal(await getApiKeyRemoved('elevenlabs'), null);
});

test('storage: a save whose key store never answers fails in time, stores nothing, and the next save works', async () => {
  const store = setup();
  store.hang.add('save');
  setSecretStepTimeoutForTests(20);
  try {
    await assert.rejects(setApiKey('elevenlabs', KEY), TimeoutError);
    assert.equal('elevenLabsApiKey' in mockLocal.data, false);
    assert.ok(!JSON.stringify(mockLocal.data).includes(KEY));
    store.hang.clear();
    await setApiKey('elevenlabs', KEY);
    assert.equal(await getApiKey('elevenlabs'), KEY);
  } finally {
    setSecretStepTimeoutForTests(5_000);
  }
});

test('storage: "Stop reading and delete my data" finishes even if the key store never deletes', async () => {
  const store = setup();
  await setApiKey('elevenlabs', KEY);
  store.hang.add('remove');
  setSecretStepTimeoutForTests(20);
  try {
    await revokeConsentAndClear();
    assert.deepEqual(mockLocal.data, {});
    await clearSecrets();
  } finally {
    setSecretStepTimeoutForTests(5_000);
  }
});
