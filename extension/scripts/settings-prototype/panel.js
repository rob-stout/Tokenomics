/*
 * Settings prototype only (never part of an extension build).
 *
 * The review page around the real Settings and popup bundles: one shared
 * hub of fake extension state, the two product frames (srcdoc iframes, so
 * no style crosses the boundary either way), and a review panel in a shadow
 * root for what is environment rather than product: appearance, browser
 * build, platform, width, and coherent fake-data scenarios.
 *
 * Expects window.__TOK (bundles, CSS, mock source, version, commit), written
 * by scripts/build-settings-prototype.mjs.
 */
(() => {
  const T = window.__TOK;
  const MIN = 60_000;
  const HOUR = 60 * MIN;

  // ── Fake data ─────────────────────────────────────────────────────────

  const WEB = ['claude', 'chatgpt', 'midjourney', 'geminiConsumer', 'elevenlabs', 'grok', 'perplexity', 'leonardo', 'suno', 'udio'];
  const SNAPSHOT_KEY = {
    claude: 'claudeSnapshot',
    chatgpt: 'chatgptSnapshot',
    midjourney: 'midjourneySnapshot',
    geminiConsumer: 'geminiConsumerSnapshot',
    elevenlabs: 'elevenLabsSnapshot',
    grok: 'grokSnapshot',
    perplexity: 'perplexitySnapshot',
    leonardo: 'leonardoSnapshot',
    suno: 'sunoSnapshot',
    udio: 'udioSnapshot',
  };
  // Obviously fake plan labels and numbers.
  const READINGS = {
    claude: ['Session', 42, 3, 18000, 'Weekly', 61, 70, 604800, 'Demo Max'],
    chatgpt: ['3-hour', 18, 2, 10800, 'Thinking · week', 7, 100, 604800, 'Demo Plus'],
    midjourney: ['Fast hours', 55, 200, 2592000, null, 0, 0, 0, 'Demo Standard'],
    geminiConsumer: ['Daily', 23, 9, 86400, null, 0, 0, 0, 'Demo Pro'],
    elevenlabs: ['Credits', 37, 300, 2592000, null, 0, 0, 0, 'Demo Creator'],
    grok: ['Queries', 10, 5, 86400, null, 0, 0, 0, 'Demo'],
    perplexity: ['Pro searches', 28, 120, 604800, null, 0, 0, 0, 'Demo Pro'],
    leonardo: ['Credits', 30, 400, 2592000, null, 0, 0, 0, 'Demo Apprentice'],
    suno: ['Credits', 64, 500, 2592000, null, 0, 0, 0, 'Demo Pro'],
    udio: ['Credits', 12, 450, 2592000, null, 0, 0, 0, 'Demo Standard'],
  };
  const AGES = { claude: 3, chatgpt: 12, midjourney: 26 * 60, geminiConsumer: 8, elevenlabs: 20, grok: 45, perplexity: 6, leonardo: 40, suno: 90, udio: 14 };

  function windowOf(now, label, utilization, hours, seconds) {
    return { label, utilization, resetsAt: new Date(now + hours * HOUR).toISOString(), windowDurationSec: seconds };
  }

  function snapshotFor(id, now) {
    const [l1, u1, h1, s1, l2, u2, h2, s2, plan] = READINGS[id];
    return {
      provider: id,
      shortWindow: windowOf(now, l1, u1, h1, s1),
      longWindow: l2 ? windowOf(now, l2, u2, h2, s2) : null,
      extras: {},
      planLabel: plan,
      capturedAt: now - AGES[id] * MIN,
    };
  }

  function nativeFor(id, now, minutesAgo) {
    return {
      provider: id,
      capturedAt: new Date(now - minutesAgo * MIN).toISOString(),
      shortWindow: { label: '5-hour', utilization: 0.21, resetsAt: new Date(now + 2 * HOUR).toISOString(), windowDurationSec: 18000 },
      longWindow: { label: 'Weekly', utilization: 0.34, resetsAt: new Date(now + 90 * HOUR).toISOString(), windowDurationSec: 604800 },
      planLabel: 'Demo',
    };
  }

  function trace(provider, outcome, steps, minutesAgo, now, trigger = 'alarm') {
    const at = Math.floor(now / MIN) * MIN - minutesAgo * MIN;
    return { provider, trigger, at, ms: 800, outcome, ok: outcome === 'ok', steps };
  }
  const OK_GATES = [
    { step: 'consent', result: 'ok' },
    { step: 'backoff', result: 'ok' },
  ];
  const OK_TAIL = [
    { step: 'parse', result: 'ok' },
    { step: 'store', result: 'ok' },
    { step: 'sync', result: 'ok' },
  ];

  const CONNECTED_BRIDGE = (now) => ({
    lastSuccessAt: now - MIN,
    lastBridgeSchemaVersion: 2,
    lastMacAppVersion: '2.10.5',
    status: [],
    macAppRunning: true,
    macAppPresent: true,
  });
  const NO_BRIDGE = { lastSuccessAt: null, lastBridgeSchemaVersion: null, lastMacAppVersion: null, status: [] };

  /** Preferences that survive a scenario switch (only Reset clears them). */
  const PREFERENCE_KEYS = ['textSize', 'groupByCompany', 'showSiteNames', 'providerOrder', 'providerVisibility', 'selectedTab', 'pinnedProvider'];

  const SCENARIOS = {
    healthy: 'Everything healthy',
    fresh: 'Fresh install (nothing read yet)',
    mixed: 'Mixed problems',
  };

  /** One coherent fake state: the scenario, then the switches on top. */
  function buildState(opts, now) {
    const data = { consent: { version: 99, grantedAt: now - 30 * 24 * HOUR }, chatgptPlanAuto: 'plus' };
    const traces = { last: {}, attempt: {}, failed: {} };
    const missing = new Set();
    const keys = { elevenlabs: false, leonardo: false };

    if (opts.scenario !== 'fresh') {
      for (const id of WEB) {
        data[SNAPSHOT_KEY[id]] = snapshotFor(id, now);
      }
      for (const id of ['claude', 'chatgpt', 'midjourney', 'elevenlabs', 'grok', 'perplexity', 'leonardo', 'udio']) {
        data[`${id === 'elevenlabs' ? 'elevenLabs' : id}Auth`] = 'authenticated';
      }
      traces.last.claude = trace('claude', 'ok', [...OK_GATES, { step: 'organizations', result: 'ok', ms: 210 }, { step: 'usage', result: 'ok', ms: 320 }, ...OK_TAIL], 3, now);
      traces.last.chatgpt = trace('chatgpt', 'ok', [...OK_GATES, { step: 'session', result: 'ok', ms: 140 }, { step: 'codex-usage', result: 'ok', ms: 260 }, ...OK_TAIL], 12, now);
      traces.last.grok = trace('grok', 'ok', [...OK_GATES, { step: 'rate-limits', result: 'ok', ms: 190 }, ...OK_TAIL], 45, now);
    }

    if (opts.scenario === 'mixed') {
      // Grok: signed out since its last reading.
      data.grokAuth = 'unauthenticated';
      data.grokSnapshot.capturedAt = now - 3 * 24 * HOUR;
      traces.last.grok = trace('grok', 'failed', [...OK_GATES, { step: 'rate-limits', result: 'http-401', ms: 150 }, { step: 'sign-in', result: 'signed-out' }], 4, now);
      traces.failed.grok = traces.last.grok;
      // Perplexity: waiting after a rate limit.
      data.perplexityBackoff = { until: now + 8 * MIN, nextDelayMs: 600000 };
      traces.last.perplexity = trace('perplexity', 'not-attempted', [{ step: 'consent', result: 'ok' }, { step: 'backoff', result: 'backoff' }], 1, now);
      traces.attempt.perplexity = trace('perplexity', 'failed', [...OK_GATES, { step: 'quota', result: 'http-429', ms: 120 }], 9, now);
      // ElevenLabs: the saved API key was rejected.
      keys.elevenlabs = true;
      data.elevenLabsSnapshot.capturedAt = now - 2 * 24 * HOUR;
      traces.last.elevenlabs = trace('elevenlabs', 'failed', [...OK_GATES, { step: 'key', result: 'ok', detail: 'api-key' }, { step: 'subscription', result: 'key-rejected', ms: 160 }], 6, now);
      traces.failed.elevenlabs = traces.last.elevenlabs;
      // Suno: never read. Udio: never signed in.
      delete data.sunoSnapshot;
      delete data.udioSnapshot;
      data.udioAuth = 'unauthenticated';
      traces.last.udio = trace('udio', 'failed', [...OK_GATES, { step: 'session', result: 'http-401', ms: 150 }], 7, now);
      if (opts.build === 'safari') {
        // Claude: Safari reads through an open claude.ai tab, and none is open.
        traces.last.claude = trace('claude', 'not-attempted', [...OK_GATES, { step: 'access', result: 'ok' }, { step: 'tab', result: 'no-tab' }], 2, now);
        // Leonardo: one of its sites isn't allowed yet.
        missing.add('https://api.leonardo.ai/*');
        traces.last.leonardo = trace('leonardo', 'not-attempted', [...OK_GATES, { step: 'access', result: 'no-access' }], 5, now);
      }
    }

    if (opts.mac === 'connected') {
      data.bridgeState = CONNECTED_BRIDGE(now);
      if (opts.scenario !== 'fresh') {
        data.nativeSnapshots = {
          codex: nativeFor('codex', now, 2),
          gemini: nativeFor('gemini', now, 5),
          copilot: nativeFor('copilot', now, 30),
          cursor: nativeFor('cursor', now, 15),
        };
        traces.last['mac-sync'] = trace('mac-sync', 'ok', [{ step: 'snapshots', result: 'ok', detail: 4 }, { step: 'host', result: 'ok', ms: 40 }, { step: 'reply', result: 'ok' }], 1, now, 'reading');
      }
    } else {
      data.bridgeState = NO_BRIDGE;
    }

    if (opts.elevenKey === 'saved') keys.elevenlabs = true;
    if (opts.elevenKey === 'not-saved') keys.elevenlabs = false;
    if (opts.plan === 'override') data.chatgptPlanOverride = 'pro';

    data.readTraces = traces;
    return { data, missing, keys };
  }

  // ── The hub (shared by both frames) ───────────────────────────────────

  const defaults = () => ({
    theme: 'system',
    build: 'chromium',
    platform: /Mac/i.test(navigator.platform) ? 'mac' : 'win',
    width: 720,
    scenario: 'healthy',
    mac: 'connected',
    elevenKey: 'scenario',
    plan: 'auto',
    popup: true,
    collapsed: false,
  });
  let opts = defaults();

  const hub = {
    version: T.version,
    areas: { local: {}, session: {} },
    storageListeners: new Set(),
    permissionListeners: new Set(),
    themeListeners: new Set(),
    missingOrigins: new Set(),
    keys: { elevenlabs: false, leonardo: false },
    get theme() {
      return opts.theme;
    },
    get platform() {
      return opts.platform;
    },
    get build() {
      return opts.build;
    },
    hashes: {},
    emit(area, changes) {
      const text = JSON.stringify(changes);
      for (const fn of [...hub.storageListeners]) {
        try {
          fn(text, area);
        } catch {
          hub.storageListeners.delete(fn); // a frame that has gone away
        }
      }
    },
    set(area, itemsJson) {
      const items = JSON.parse(itemsJson);
      const changes = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: hub.areas[area][k], newValue: v };
        hub.areas[area][k] = v;
      }
      hub.emit(area, changes);
    },
    remove(area, keysJson) {
      const changes = {};
      for (const k of JSON.parse(keysJson)) {
        if (k in hub.areas[area]) {
          changes[k] = { oldValue: hub.areas[area][k] };
          delete hub.areas[area][k];
        }
      }
      hub.emit(area, changes);
    },
    clear(area) {
      const changes = {};
      for (const [k, v] of Object.entries(hub.areas[area])) changes[k] = { oldValue: v };
      hub.areas[area] = {};
      hub.emit(area, changes);
    },
    permissionsChanged(kind) {
      for (const fn of [...hub.permissionListeners]) {
        try {
          fn(kind);
        } catch {
          hub.permissionListeners.delete(fn);
        }
      }
    },
    /** Safari's prompt, simulated: the person allows the sites asked for. */
    requestOrigins(originsJson) {
      for (const o of JSON.parse(originsJson)) hub.missingOrigins.delete(o);
      notify('Safari would ask to allow these sites. Prototype: allowed.');
      setTimeout(() => hub.permissionsChanged('added'), 0);
      return true;
    },
    handleMessage(messageJson) {
      const m = JSON.parse(messageJson) || {};
      switch (m.kind) {
        case 'API_KEY_STATUS':
          return { kind: 'API_KEY_STATUS', saved: !!hub.keys[m.provider], removed: null, canStoreNow: false };
        case 'API_KEY_SAVE':
          if (/reject|bad/i.test(m.key)) {
            return { kind: 'API_KEY_RESULT', ok: false, error: 'Prototype: that key was rejected (any key containing "bad" or "reject" is).' };
          }
          hub.keys[m.provider] = true;
          return { kind: 'API_KEY_RESULT', ok: true };
        case 'API_KEY_REMOVE':
          hub.keys[m.provider] = false;
          return { kind: 'ACK' };
        case 'CHATGPT_SET_PLAN':
          if (m.plan === 'auto') hub.remove('local', JSON.stringify(['chatgptPlanOverride']));
          else hub.set('local', JSON.stringify({ chatgptPlanOverride: m.plan }));
          return { kind: 'ACK' };
        case 'REFRESH_REQUESTED':
          return { kind: 'REFRESH_COMPLETE' };
        default:
          return { kind: 'ACK' };
      }
    },
    openOptions() {
      notify('The popup’s gear opens Settings.');
    },
    notify: (text) => notify(text),
    frameHash(name, hash) {
      hub.hashes[name] = hash;
    },
  };
  window.__tokHub = hub;

  function loadState({ keepPreferences }) {
    const kept = {};
    if (keepPreferences) {
      for (const k of PREFERENCE_KEYS) if (k in hub.areas.local) kept[k] = hub.areas.local[k];
    }
    const { data, missing, keys } = buildState(opts, Date.now());
    hub.areas = { local: { ...data, ...kept }, session: {} };
    hub.missingOrigins = missing;
    hub.keys = keys;
  }

  // ── Frames ────────────────────────────────────────────────────────────

  const esc = (s) => s.replace(/<\/script/gi, '<\\/script');

  function frameDoc(kind, hash) {
    const bundle = T.bundles[kind][opts.build];
    const css = kind === 'options' ? T.optionsCss : T.popupCss;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark">
<style>${css}</style>
<script>${esc(T.mock)}</script>
<script>${hash ? `history.replaceState(null, '', 'about:srcdoc' + ${JSON.stringify(hash)});` : ''}</script>
</head><body><div id="app"></div><script>${esc(bundle)}</script></body></html>`;
  }

  const stage = document.createElement('main');
  stage.className = 'stage';
  document.body.append(stage);

  const settingsWrap = document.createElement('section');
  settingsWrap.className = 'pane pane--settings';
  const settingsLabel = document.createElement('p');
  settingsLabel.className = 'pane__label';
  /** A fresh frame each load: re-pointing an existing one would add browser-history entries. */
  function makeFrame(name, title) {
    const frame = document.createElement('iframe');
    frame.name = name;
    frame.title = title;
    frame.setAttribute('allow', 'clipboard-write');
    return frame;
  }
  let settingsFrame = makeFrame('settings', 'Settings (real code)');
  settingsWrap.append(settingsLabel, settingsFrame);

  const popupWrap = document.createElement('section');
  popupWrap.className = 'pane pane--popup';
  const popupLabel = document.createElement('p');
  popupLabel.className = 'pane__label';
  popupLabel.textContent = 'Toolbar popup (real code, same data)';
  let popupFrame = makeFrame('popup', 'Toolbar popup (real code)');
  popupWrap.append(popupLabel, popupFrame);
  stage.append(settingsWrap, popupWrap);

  function reloadFrames() {
    const nextSettings = makeFrame('settings', 'Settings (real code)');
    nextSettings.srcdoc = frameDoc('options', hub.hashes.settings || '');
    settingsFrame.replaceWith(nextSettings);
    settingsFrame = nextSettings;
    const nextPopup = makeFrame('popup', 'Toolbar popup (real code)');
    nextPopup.srcdoc = frameDoc('popup', '');
    popupFrame.replaceWith(nextPopup);
    popupFrame = nextPopup;
    layout();
  }

  // The real popup window grows to fit its content (up to the browser's 600px
  // cap); the frame follows the popup's height the same way.
  function fitPopup() {
    try {
      const doc = popupFrame.contentDocument;
      const root = doc && doc.querySelector('.popup');
      if (root) {
        const h = Math.min(600, Math.ceil(root.getBoundingClientRect().height));
        const w = Math.ceil(doc.body.getBoundingClientRect().width);
        if (h > 0) popupFrame.style.height = `${h}px`;
        if (w > 0) popupFrame.style.width = `${w}px`;
      }
    } catch {
      /* frame not ready */
    }
    requestAnimationFrame(fitPopup);
  }
  requestAnimationFrame(fitPopup);

  function layout() {
    settingsFrame.style.width = `${opts.width}px`;
    settingsLabel.textContent = `Settings (real code) · ${opts.width === 720 ? 'wide' : 'narrow'}, ${opts.width}px`;
    popupWrap.hidden = !opts.popup;
    document.documentElement.dataset.theme = resolvedTheme();
  }

  function resolvedTheme() {
    if (opts.theme !== 'system') return opts.theme;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    layout();
    if (opts.theme === 'system') hub.themeListeners.forEach((fn) => fn());
  });

  // ── Review panel (shadow root: its styles and the product's never meet) ──

  const host = document.createElement('div');
  host.className = 'review-host';
  document.body.prepend(host);
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; }
  .panel { position: fixed; top: 0; left: 0; right: 0; z-index: 10; font: 12px/1.4 -apple-system, system-ui, sans-serif;
    color: #1d1d1f; background: #ececec; border-bottom: 1px solid #c8c8c8; }
  .top { display: flex; align-items: center; gap: 12px; padding: 6px 12px; }
  .title { font-weight: 600; }
  .note { opacity: 0.75; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .controls { display: flex; flex-wrap: wrap; gap: 6px 16px; padding: 0 12px 8px; }
  .controls[hidden] { display: none; }
  .group { display: flex; align-items: center; gap: 6px; }
  .group > span { opacity: 0.7; }
  .seg { display: inline-flex; border: 1px solid #b5b5b5; border-radius: 6px; overflow: hidden; }
  .seg button { font: inherit; padding: 2px 8px; border: 0; background: transparent; color: inherit; cursor: pointer; }
  .seg button + button { border-left: 1px solid #b5b5b5; }
  .seg button[aria-pressed="true"] { background: #1d1d1f; color: #fff; }
  select, .btn { font: inherit; padding: 2px 6px; border: 1px solid #b5b5b5; border-radius: 6px; background: #fff; color: #1d1d1f; }
  .btn { cursor: pointer; }
  button:focus-visible, select:focus-visible { outline: 2px solid #0a64d8; outline-offset: 1px; }
  .toast { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); max-width: min(720px, 90vw); padding: 8px 12px;
    font: 12px/1.4 -apple-system, system-ui, sans-serif; color: #fff; background: rgba(20, 20, 20, 0.92); border-radius: 8px;
    word-break: break-all; z-index: 11; }
  .toast[hidden] { display: none; }
</style>
<div class="panel" role="region" aria-label="Review panel (not part of the product)">
  <div class="top">
    <span class="title">Review panel</span>
    <span class="note"></span>
    <button class="btn" data-collapse aria-expanded="true">Hide controls</button>
  </div>
  <div class="controls"></div>
</div>
<div class="toast" role="status" hidden></div>`;

  const panel = shadow.querySelector('.panel');
  const controls = shadow.querySelector('.controls');
  const collapse = shadow.querySelector('[data-collapse]');
  const toast = shadow.querySelector('.toast');
  shadow.querySelector('.note').textContent =
    `A prototype running the real Settings and popup code (extension ${T.version}, commit ${T.commit}, built ${T.builtAt}) with fake data. Nothing here is sent anywhere.`;

  let toastTimer = 0;
  function notify(text) {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.hidden = true), 6000);
  }

  /** A segmented control: [label, key, [[value, text], …], what changing it needs]. */
  function segmented(label, key, choices, apply) {
    const group = document.createElement('div');
    group.className = 'group';
    const name = document.createElement('span');
    name.textContent = label;
    const seg = document.createElement('div');
    seg.className = 'seg';
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', label);
    for (const [value, text] of choices) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.dataset.key = key;
      b.dataset.value = String(value);
      b.addEventListener('click', () => {
        opts[key] = value;
        sync();
        apply();
      });
      seg.append(b);
    }
    group.append(name, seg);
    controls.append(group);
  }

  const themeOnly = () => {
    layout();
    hub.themeListeners.forEach((fn) => fn());
  };
  const reloadOnly = () => reloadFrames();
  const newState = () => {
    loadState({ keepPreferences: true });
    reloadFrames();
  };

  segmented('Appearance', 'theme', [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']], themeOnly);
  segmented('Browser build', 'build', [['chromium', 'Chrome/Edge'], ['safari', 'Safari']], newState);
  segmented('Platform', 'platform', [['mac', 'Mac'], ['win', 'Windows']], reloadOnly);
  segmented('Width', 'width', [[720, 'Wide 720'], [360, 'Narrow 360']], layout);

  const scenarioGroup = document.createElement('div');
  scenarioGroup.className = 'group';
  scenarioGroup.innerHTML = '<span>Data</span>';
  const scenarioSelect = document.createElement('select');
  scenarioSelect.setAttribute('aria-label', 'Data scenario');
  for (const [value, text] of Object.entries(SCENARIOS)) scenarioSelect.add(new Option(text, value));
  scenarioSelect.addEventListener('change', () => {
    opts.scenario = scenarioSelect.value;
    newState();
  });
  scenarioGroup.append(scenarioSelect);
  controls.append(scenarioGroup);

  segmented('Mac app', 'mac', [['connected', 'Connected'], ['none', 'Not connected']], newState);
  segmented('ElevenLabs key', 'elevenKey', [['scenario', 'As scenario'], ['saved', 'Saved'], ['not-saved', 'Not saved']], newState);
  segmented('ChatGPT plan', 'plan', [['auto', 'Auto'], ['override', 'Override (Pro 200)']], newState);
  segmented('Popup', 'popup', [[true, 'Show'], [false, 'Hide']], layout);

  const reset = document.createElement('button');
  reset.className = 'btn';
  reset.type = 'button';
  reset.textContent = 'Reset';
  reset.title = 'Back to the first state, preferences included';
  reset.addEventListener('click', () => {
    const keep = { collapsed: opts.collapsed };
    opts = { ...defaults(), ...keep };
    hub.hashes = {};
    sync();
    loadState({ keepPreferences: false });
    reloadFrames();
  });
  controls.append(reset);

  collapse.addEventListener('click', () => {
    opts.collapsed = !opts.collapsed;
    sync();
  });

  function sync() {
    for (const b of shadow.querySelectorAll('.seg button')) {
      b.setAttribute('aria-pressed', String(String(opts[b.dataset.key]) === b.dataset.value));
    }
    scenarioSelect.value = opts.scenario;
    controls.hidden = opts.collapsed;
    collapse.textContent = opts.collapsed ? 'Show controls' : 'Hide controls';
    collapse.setAttribute('aria-expanded', String(!opts.collapsed));
    requestAnimationFrame(() => {
      document.documentElement.style.setProperty('--panel-height', `${panel.getBoundingClientRect().height}px`);
    });
  }

  sync();
  loadState({ keepPreferences: false });
  reloadFrames();
})();
