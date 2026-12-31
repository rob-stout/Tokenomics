/**
 * What kind of script context this code is running in.
 *
 * Why it matters: Safari's extension service worker runs on the web process's
 * main thread, and storing a CryptoKey in IndexedDB there deadlocks the whole
 * extension (see secrets.ts, refuseCryptoKeysWhen). The Safari build therefore
 * runs its background as a non-persistent page; this check lets the key store
 * and the self-test notice if that ever regresses to a service worker.
 *
 * Pure apart from the scope it inspects, so it runs under node tests.
 */

export type ScriptContext = 'service_worker' | 'page' | 'other';

interface ScopeLike {
  ServiceWorkerGlobalScope?: unknown;
  document?: unknown;
}

export function scriptContext(scope: object = globalThis): ScriptContext {
  const s = scope as ScopeLike;
  // Looked up on the scope, not as a bare global: pages and node don't define it.
  if (typeof s.ServiceWorkerGlobalScope === 'function' && scope instanceof s.ServiceWorkerGlobalScope) {
    return 'service_worker';
  }
  return typeof s.document === 'object' && s.document !== null ? 'page' : 'other';
}

/**
 * Whether storing or reading a CryptoKey in IndexedDB would deadlock here:
 * only a Safari build running as a service worker. Chrome and Edge workers
 * store CryptoKeys fine.
 */
export function cryptoKeysDeadlockHere(safariBuild: boolean, scope: object = globalThis): boolean {
  return safariBuild && scriptContext(scope) === 'service_worker';
}
