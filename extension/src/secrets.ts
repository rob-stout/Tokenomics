/**
 * How the extension keeps secrets (see storage.ts for where each one goes):
 *
 * - Sign-in tokens captured from a site live in memory-only session storage,
 *   so they never reach disk and are gone when the browser quits.
 * - API keys the user pastes must survive a restart, so they are stored in
 *   `storage.local` encrypted with AES-GCM under a non-extractable CryptoKey
 *   kept in IndexedDB. Only ciphertext + IV are in `storage.local`.
 *
 * Polyfill-free and dependency-injected (storage areas, key store) so the
 * logic runs under node:test with in-memory fakes.
 */

/** The subset of a `storage.StorageArea` this module uses. */
export interface StorageAreaLike {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  clear(): Promise<void>;
}

/** Where the encryption key lives. Production: IndexedDB (indexedDbKeyStore). */
export interface KeyStore {
  load(): Promise<CryptoKey | null>;
  save(key: CryptoKey): Promise<void>;
  remove(): Promise<void>;
  /** Whether a CryptoKey can be stored right now. Leaves nothing behind; never throws. */
  probe(): Promise<boolean>;
}

/** What an encrypted API key looks like in `storage.local`. */
export interface EncryptedSecret {
  v: 1;
  iv: string;
  data: string;
}

/**
 * Stand-in for `storage.session` where the browser lacks it. A variable in the
 * background worker is lost when the worker is stopped, which only costs a
 * re-capture on the next site visit; falling back to disk would break the promise.
 */
export function memoryArea(): StorageAreaLike {
  const items = new Map<string, unknown>();
  const list = (keys: string | string[]) => (Array.isArray(keys) ? keys : [keys]);
  return {
    async get(keys) {
      const out: Record<string, unknown> = {};
      for (const k of list(keys)) if (items.has(k)) out[k] = items.get(k);
      return out;
    },
    async set(values) {
      for (const [k, v] of Object.entries(values)) items.set(k, v);
    },
    async remove(keys) {
      for (const k of list(keys)) items.delete(k);
    },
    async clear() {
      items.clear();
    },
  };
}

const DB_NAME = 'tokenomics-secrets';
const DB_STORE = 'keys';
const DB_KEY = 'apiKeyEncryption';
const DB_PROBE = 'probe';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(DB_STORE, mode);
      const req = run(tx.objectStore(DB_STORE));
      // Resolve on commit, not on the request: a key must be on disk before
      // anything is encrypted with it.
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    // Closed after each use so deleting the database is never blocked by us.
    db.close();
  }
}

/** The key is stored as a CryptoKey object (structured clone), never as bytes JS can read. */
export function indexedDbKeyStore(): KeyStore {
  return {
    async load() {
      const raw = await withStore<unknown>('readonly', (s) => s.get(DB_KEY));
      return raw instanceof CryptoKey ? raw : null;
    },
    async save(key) {
      await withStore('readwrite', (s) => s.put(key, DB_KEY));
    },
    // The same put that fails on Safari 17 (DataCloneError), under a scratch id
    // and deleted in the same transaction, so nothing is ever committed. Only
    // called once a failed save has already opened (and so created) the database.
    async probe() {
      try {
        const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
        await withStore('readwrite', (s) => {
          s.put(key, DB_PROBE);
          return s.delete(DB_PROBE);
        });
        return true;
      } catch {
        return false;
      }
    },
    // Deletes the whole database: opening it to delete the entry would create
    // an empty one on a profile that never had a key.
    remove() {
      return new Promise<void>((resolve, reject) => {
        const req = indexedDB.deleteDatabase(DB_NAME);
        let blocked = false;
        req.onsuccess = () => resolve();
        // After onblocked nobody is waiting on the promise, so only a log is left.
        req.onerror = () =>
          blocked ? console.warn('[tokenomics] deleting the key store failed', req.error) : reject(req.error);
        // Another context still has it open. The delete stays queued and runs
        // when that connection closes (ours close after each use), and any
        // later open waits behind it, so there is nothing to wait for.
        req.onblocked = () => {
          blocked = true;
          resolve();
        };
      });
    },
  };
}

// One creation at a time: two concurrent first-time saves would otherwise each
// make a key, and the one stored last would orphan the other's ciphertext.
let creating: Promise<CryptoKey> | null = null;

function loadOrCreateKey(store: KeyStore): Promise<CryptoKey> {
  creating ??= (async () => {
    const existing = await store.load();
    if (existing) return existing;
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await store.save(key);
    return key;
  })().finally(() => {
    creating = null;
  });
  return creating;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function isEncryptedSecret(raw: unknown): raw is EncryptedSecret {
  const r = raw as Partial<EncryptedSecret> | null | undefined;
  return !!r && r.v === 1 && typeof r.iv === 'string' && typeof r.data === 'string';
}

/** Throws if the key can't be created or stored — the caller must then store nothing. */
export async function encryptSecret(plain: string, store: KeyStore): Promise<EncryptedSecret> {
  const key = await loadOrCreateKey(store);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
  return { v: 1, iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}

/**
 * Null on any failure (key gone, IndexedDB cleared, value corrupted): the
 * caller treats the key as absent. Never throws, so a poll can't crash on it.
 */
export async function decryptSecret(raw: unknown, store: KeyStore): Promise<string | null> {
  if (!isEncryptedSecret(raw)) return null;
  try {
    const key = await store.load();
    if (!key) return null;
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(raw.iv) }, key, fromBase64(raw.data));
    const text = new TextDecoder().decode(plain);
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

/**
 * Non-secret marker that the migration deleted a plaintext key it couldn't
 * encrypt, so the options page can say why the key is gone. Cleared when a key
 * is saved, and with everything else by "Stop reading and delete my data".
 */
export function removedFlagKey(apiKeyStorageKey: string): string {
  return `${apiKeyStorageKey}Removed`;
}

/**
 * Why a key couldn't be stored, so the copy only promises an update where one
 * fixes it. 'safari-update': the Safari build hit the known failure (the
 * worker can't store a CryptoKey, DataCloneError, WebKit bug 183167, fixed in
 * Safari 18, which every supported macOS can install). Anything else is a
 * storage error that an update isn't known to fix.
 */
export type KeyStoreFailure = 'safari-update' | 'storage-error';

export function keyStoreFailure(err: unknown, safariBuild: boolean): KeyStoreFailure {
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return safariBuild && name === 'DataCloneError' ? 'safari-update' : 'storage-error';
}

/**
 * One-time move for installs that stored secrets in plaintext (before 1.1.5).
 * Captured tokens are deleted from disk (they expire within the hour; the next
 * site visit captures a fresh one into session storage). Plaintext API keys are
 * encrypted in place. Safe to run on every start and to interrupt: each key is
 * replaced by its ciphertext in a single write.
 *
 * If a key can't be encrypted (Safari 17's worker can't store a CryptoKey,
 * WebKit bug 183167), it is deleted rather than left in plaintext, which the
 * consent text promises never to do; the flag records why (see keyStoreFailure)
 * so the options page can tell the user what to do.
 *
 * Encrypting takes a while (the first time it creates the key), and the user
 * may revoke, remove or replace the key meanwhile, so each write first checks
 * that the same plaintext and a consent record (any version) are still there.
 */
export async function migrateStoredSecrets(
  local: StorageAreaLike,
  store: KeyStore,
  keys: { capturedTokens: string[]; apiKeys: string[]; consentKey: string },
  safariBuild = false,
): Promise<void> {
  const found = await local.get([...keys.capturedTokens, ...keys.apiKeys, keys.consentKey]);
  const staleTokens = keys.capturedTokens.filter((k) => k in found);
  if (staleTokens.length > 0) await local.remove(staleTokens);
  if (found[keys.consentKey] === undefined) {
    // No consent record (1.1.x saved keys without checking it): nothing may be
    // kept, and encrypting would create a key store before consent.
    const plain = keys.apiKeys.filter((k) => typeof found[k] === 'string');
    if (plain.length > 0) await local.remove(plain);
    return;
  }
  for (const k of keys.apiKeys) {
    const raw = found[k];
    if (typeof raw !== 'string') continue;
    if (raw.length === 0) {
      await local.remove(k);
      continue;
    }
    let encrypted: EncryptedSecret | null = null;
    let failure: KeyStoreFailure = 'storage-error';
    try {
      encrypted = await encryptSecret(raw, store);
    } catch (err) {
      console.warn('[tokenomics] could not encrypt a stored API key; deleting it', err);
      failure = keyStoreFailure(err, safariBuild);
    }
    const now = await local.get([k, keys.consentKey]);
    if (now[keys.consentKey] === undefined) {
      // Revoked meanwhile: the revoke may have deleted the key store before
      // encryptSecret created it, which would leave an orphan key behind.
      await store.remove().catch(() => undefined);
      return;
    }
    if (now[k] !== raw) continue; // removed or replaced meanwhile
    const written = encrypted ? k : removedFlagKey(k);
    if (encrypted) {
      await local.set({ [k]: encrypted });
    } else {
      // Flag first: if the worker stops in between, the next run deletes again.
      await local.set({ [removedFlagKey(k)]: failure });
      await local.remove(k);
    }
    // A revoke can still land between the check above and the write: undo it.
    if ((await local.get(keys.consentKey))[keys.consentKey] === undefined) {
      await local.remove(written);
      await store.remove().catch(() => undefined);
      return;
    }
  }
}
