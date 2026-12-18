import type { KeyStore } from '../secrets';

/** In-memory key store; `failSave` mimics a browser that can't store a CryptoKey. */
export function fakeKeyStore(options: { failSave?: boolean } = {}): KeyStore & { key: CryptoKey | null; saves: number; probes: number } {
  const store = {
    key: null as CryptoKey | null,
    saves: 0,
    probes: 0,
    async probe() {
      store.probes += 1;
      return !options.failSave;
    },
    async load() {
      return store.key;
    },
    async save(key: CryptoKey) {
      // What IndexedDB throws for a CryptoKey from Safari 17's worker.
      if (options.failSave) throw new DOMException('Cannot store CryptoKey', 'DataCloneError');
      store.saves += 1;
      store.key = key;
    },
    async remove() {
      store.key = null;
    },
  };
  return store;
}
