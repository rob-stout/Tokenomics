import type { KeyStore } from '../secrets';

type Step = 'load' | 'save' | 'remove' | 'probe';

/** Never settles unless the caller's signal aborts it, like a stalled IndexedDB request. */
function stall<T>(signal: AbortSignal | undefined, onAbort: () => void): Promise<T> {
  return new Promise<T>((_, reject) => {
    signal?.addEventListener('abort', () => {
      onAbort();
      reject(signal.reason);
    }, { once: true });
  });
}

/**
 * In-memory key store. `failSave` mimics a browser that can't store a
 * CryptoKey; `hang` lists steps that never finish (Safari's worker, Dec 2026).
 * `aborted` counts stalled steps the caller cancelled.
 */
export function fakeKeyStore(options: { failSave?: boolean; hang?: Step[] } = {}): KeyStore & {
  key: CryptoKey | null;
  saves: number;
  probes: number;
  aborted: number;
  hang: Set<Step>;
} {
  const store = {
    key: null as CryptoKey | null,
    saves: 0,
    probes: 0,
    aborted: 0,
    hang: new Set<Step>(options.hang ?? []),
    async probe() {
      store.probes += 1;
      if (store.hang.has('probe')) return stall<boolean>(undefined, () => undefined);
      return !options.failSave;
    },
    async load(signal?: AbortSignal) {
      if (store.hang.has('load')) return stall<CryptoKey | null>(signal, () => (store.aborted += 1));
      return store.key;
    },
    async save(key: CryptoKey, signal?: AbortSignal) {
      // Aborting rolls the write back, as IDBTransaction.abort() does.
      if (store.hang.has('save')) return stall<void>(signal, () => (store.aborted += 1));
      // What IndexedDB throws for a CryptoKey from Safari 17's worker.
      if (options.failSave) throw new DOMException('Cannot store CryptoKey', 'DataCloneError');
      store.saves += 1;
      store.key = key;
    },
    async remove() {
      if (store.hang.has('remove')) return stall<void>(undefined, () => undefined);
      store.key = null;
    },
  };
  return store;
}
