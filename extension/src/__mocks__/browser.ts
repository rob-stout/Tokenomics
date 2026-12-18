/**
 * Promise-based `browser.*` stand-in, installed on import. webextension-polyfill
 * exports an existing `globalThis.browser` as-is, so a test that imports this
 * module BEFORE anything that imports the polyfill (storage.ts) can run the
 * real storage code. The polyfill captures the object once, so tests reset
 * its contents with `resetMockBrowser` instead of installing a new one.
 */

type Items = Record<string, unknown>;

export interface MockArea {
  data: Items;
  get(keys: string | string[]): Promise<Items>;
  set(items: Items): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  clear(): Promise<void>;
}

function makeArea(): MockArea {
  const area: MockArea = {
    data: {},
    async get(keys) {
      const out: Items = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) if (k in area.data) out[k] = area.data[k];
      return out;
    },
    async set(items) {
      Object.assign(area.data, items);
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete area.data[k];
    },
    async clear() {
      area.data = {};
    },
  };
  return area;
}

export const mockLocal = makeArea();
export const mockSession = makeArea();

const storage: { local: MockArea; session?: MockArea } = { local: mockLocal, session: mockSession };

(globalThis as any).browser = {
  runtime: { id: 'test-extension-id', sendMessage: async () => undefined },
  storage,
};
// The polyfill also insists on a chrome.runtime.id before it looks at `browser`.
(globalThis as any).chrome ??= { runtime: { id: 'test-extension-id' } };

/**
 * Empties both areas. `consent` seeds a current grant; `session: false` removes
 * storage.session to exercise the in-memory fallback.
 */
export function resetMockBrowser(options: { consent?: boolean; session?: boolean } = {}): void {
  mockLocal.data = options.consent === false ? {} : { consent: { version: Number.MAX_SAFE_INTEGER, grantedAt: 1 } };
  mockSession.data = {};
  if (options.session === false) delete storage.session;
  else storage.session = mockSession;
}
