/*
 * Settings prototype only (never part of an extension build).
 *
 * Runs first inside each product frame (Settings, popup) and stands in for
 * the extension APIs the real bundles use. All state lives in one hub in the
 * review page (window.parent.__tokHub), so Settings and the popup share
 * storage, see each other's changes, and keep them across frame reloads.
 * Values cross the frame boundary as JSON, so every object the product code
 * sees belongs to its own realm.
 */
(() => {
  const hub = window.parent.__tokHub;
  const json = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  // ── storage ──────────────────────────────────────────────────────────
  const storageListeners = new Set();
  const onHubChange = (changesJson, area) => {
    const changes = JSON.parse(changesJson);
    for (const fn of [...storageListeners]) {
      try {
        fn(changes, area);
      } catch (err) {
        console.error(err);
      }
    }
  };
  hub.storageListeners.add(onHubChange);
  window.addEventListener('pagehide', () => hub.storageListeners.delete(onHubChange));

  function area(name) {
    return {
      async get(keys) {
        const data = hub.areas[name];
        if (keys == null) return json(data);
        const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        const out = {};
        for (const k of list) {
          if (k in data) out[k] = json(data[k]);
          else if (keys && typeof keys === 'object' && !Array.isArray(keys)) out[k] = json(keys[k]);
        }
        return out;
      },
      async set(items) {
        hub.set(name, JSON.stringify(items));
      },
      async remove(keys) {
        hub.remove(name, JSON.stringify([].concat(keys)));
      },
      async clear() {
        hub.clear(name);
      },
    };
  }
  const local = area('local');
  const session = area('session');
  const onChanged = {
    addListener: (fn) => storageListeners.add(fn),
    removeListener: (fn) => storageListeners.delete(fn),
    hasListener: (fn) => storageListeners.has(fn),
  };

  // ── permissions (Safari site access) ─────────────────────────────────
  const permissionListeners = { added: new Set(), removed: new Set() };
  const onHubPermissions = (kind) => {
    for (const fn of [...permissionListeners[kind]]) fn({ origins: [] });
  };
  hub.permissionListeners.add(onHubPermissions);
  window.addEventListener('pagehide', () => hub.permissionListeners.delete(onHubPermissions));
  const event = (set) => ({
    addListener: (fn) => set.add(fn),
    removeListener: (fn) => set.delete(fn),
    hasListener: (fn) => set.has(fn),
  });

  // ── theme: the page reads prefers-color-scheme; the review panel drives it ──
  const realMatchMedia = window.matchMedia.bind(window);
  window.matchMedia = (query) => {
    if (!/prefers-color-scheme/.test(query)) return realMatchMedia(query);
    const real = realMatchMedia(query);
    const wantsDark = /dark/.test(query);
    const fns = new Set();
    const mql = {
      media: query,
      get matches() {
        return hub.theme === 'system' ? real.matches : (hub.theme === 'dark') === wantsDark;
      },
      onchange: null,
      addEventListener: (_type, fn) => fns.add(fn),
      removeEventListener: (_type, fn) => fns.delete(fn),
      addListener: (fn) => fns.add(fn),
      removeListener: (fn) => fns.delete(fn),
      dispatchEvent: () => true,
    };
    const fire = () => fns.forEach((fn) => fn({ matches: mql.matches, media: query }));
    hub.themeListeners.add(fire);
    window.addEventListener('pagehide', () => hub.themeListeners.delete(fire));
    real.addEventListener('change', () => {
      if (hub.theme === 'system') fire();
    });
    return mql;
  };

  // ── platform and browser, as the page reads them ─────────────────────
  Object.defineProperty(navigator, 'platform', { get: () => (hub.platform === 'mac' ? 'MacIntel' : 'Win32') });
  const fakeUserAgent =
    hub.build === 'safari'
      ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15'
      : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  Object.defineProperty(navigator, 'userAgent', { get: () => fakeUserAgent });

  // ── links: nothing leaves the page; show where a link would go instead ──
  document.addEventListener(
    'click',
    (e) => {
      const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
      const href = a?.getAttribute('href') ?? '';
      if (/^https?:/i.test(href)) {
        e.preventDefault();
        hub.notify(`Would open in a new tab: ${href}`);
      }
    },
    true,
  );

  // ── the background, as far as these pages talk to it ─────────────────
  const runtime = {
    id: 'tokenomics-settings-prototype',
    getManifest: () => ({ version: hub.version, manifest_version: 3, name: 'Tokenomics' }),
    getURL: (path) => path,
    async sendMessage(message) {
      return json(hub.handleMessage(JSON.stringify(message)));
    },
    openOptionsPage: async () => hub.openOptions(),
    onMessage: event(new Set()),
    lastError: undefined,
    // The Mac bridge: there's no Mac here, so a send never answers.
    sendNativeMessage: () => undefined,
  };

  window.chrome = {
    runtime,
    storage: {
      local: {
        get: (keys, cb) => void local.get(keys).then(cb),
        set: (items, cb) => void local.set(items).then(() => cb && cb()),
        remove: (keys, cb) => void local.remove(keys).then(() => cb && cb()),
      },
    },
  };

  window.browser = {
    runtime,
    storage: { local, session, onChanged },
    permissions: {
      async contains({ origins }) {
        return origins.every((o) => !hub.missingOrigins.has(o));
      },
      async request({ origins }) {
        return hub.requestOrigins(JSON.stringify(origins));
      },
      onAdded: event(permissionListeners.added),
      onRemoved: event(permissionListeners.removed),
    },
    tabs: {
      async query() {
        return [];
      },
      async create({ url }) {
        hub.notify(`Would open in a new tab: ${url}`);
        return {};
      },
      async reload() {},
      async update() {
        return {};
      },
    },
    extension: { inIncognitoContext: false },
  };

  // The page lives at about:srcdoc, but relative addresses resolve against
  // the review file's URL. Keep only the #page part of each address the
  // settings code writes, on this document's own URL, so routes work as in a tab.
  const keepHash = (url) => {
    if (url == null) return url;
    const base = location.href.split('#')[0];
    const i = String(url).indexOf('#');
    return i === -1 ? base : base + String(url).slice(i);
  };
  const push = history.pushState.bind(history);
  const replace = history.replaceState.bind(history);
  history.pushState = (state, title, url) => push(state, title, keepHash(url));
  history.replaceState = (state, title, url) => replace(state, title, keepHash(url));
  const report = () => hub.frameHash(window.name, location.hash);
  window.addEventListener('hashchange', report);
  window.addEventListener('popstate', report);
  const wrapReport = (fn) => (...args) => {
    fn(...args);
    report();
  };
  history.pushState = wrapReport(history.pushState);
  history.replaceState = wrapReport(history.replaceState);
})();
