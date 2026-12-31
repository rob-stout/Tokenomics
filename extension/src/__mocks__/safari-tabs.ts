/**
 * Safari's tab route under node, for `*.safari.test.ts` (built with
 * `__SAFARI_BUILD__` true, see build-tests.mjs). Fake tabs answer
 * `tabs.query`, and `scripting.executeScript` really runs the injected
 * function with the tab's `location` and a fake site behind `fetch`, so the
 * code that runs inside a Safari tab is exercised as well.
 *
 * Import after './browser' (it adds to the same `browser` object).
 */

export interface FakeTab {
  id: number;
  url: string;
  status?: 'loading' | 'complete';
  active?: boolean;
  incognito?: boolean;
  lastAccessed?: number;
  /** Safari won't run scripts here (a tab loaded before the extension was turned on). */
  refuses?: boolean;
  /** executeScript never answers in this tab. */
  hangs?: boolean;
}

/** The fake site behind the in-tab `fetch` (and the background's own). */
export type SiteHandler = (url: string, init: RequestInit) => Promise<Response> | Response;

export const safari = {
  tabs: [] as FakeTab[],
  queries: 0,
  executes: 0,
  /** URLs the fake site was asked for, in order. */
  requests: [] as string[],
  site: (async () => new Response('{}', { status: 404 })) as SiteHandler,
  reloaded: [] as number[],
  focused: [] as number[],
};

/** A response whose `url` is set, as a real fetch's is. */
export function siteResponse(body: unknown, status = 200, url = ''): Response {
  const res = new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
  if (url) Object.defineProperty(res, 'url', { value: url });
  return res;
}

function patternMatches(pattern: string, url: string): boolean {
  return url.startsWith(pattern.replace(/\*$/, ''));
}

const g = globalThis as any;

g.fetch = async (url: string, init: RequestInit = {}) => {
  safari.requests.push(url);
  const res = await safari.site(url, init);
  if (!res.url) Object.defineProperty(res, 'url', { value: url });
  return res;
};

g.browser.tabs = {
  async query({ url }: { url: string }) {
    safari.queries += 1;
    return safari.tabs.filter((t) => patternMatches(url, t.url)).map((t) => ({ ...t }));
  },
  async reload(tabId: number) {
    safari.reloaded.push(tabId);
  },
  async update(tabId: number) {
    safari.focused.push(tabId);
  },
};

g.browser.scripting = {
  async executeScript({ target, func, args }: { target: { tabId: number }; func: (...a: unknown[]) => unknown; args: unknown[] }) {
    safari.executes += 1;
    const tab = safari.tabs.find((t) => t.id === target.tabId);
    if (!tab) throw new Error(`No tab with id: ${target.tabId}.`);
    if (tab.hangs) return new Promise(() => undefined);
    if (tab.refuses) throw new Error('Invalid call to scripting.executeScript(). Could not execute script on this tab.');
    g.location = { origin: new URL(tab.url).origin };
    return [{ result: await func(...args) }];
  },
  async getRegisteredContentScripts() {
    return [];
  },
  async registerContentScripts() {},
  async updateContentScripts() {},
};

g.browser.permissions = {
  contains: async () => true,
  onAdded: { addListener: () => undefined },
  onRemoved: { addListener: () => undefined },
};

/** Fresh tabs, counters and site for each test. */
export function resetSafari(tabs: FakeTab[] = [], site?: SiteHandler): void {
  safari.tabs = tabs;
  safari.queries = 0;
  safari.executes = 0;
  safari.requests = [];
  safari.reloaded = [];
  safari.focused = [];
  safari.site = site ?? (async () => new Response('{}', { status: 404 }));
}
