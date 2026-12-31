// Must be imported before anything that loads the polyfill (storage.ts).
import { mockLocal, resetMockBrowser } from './__mocks__/browser';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  ageText,
  browserFromUserAgent,
  buildDiagnosticsReport,
  formatDiagnosticsReport,
  githubIssueUrl,
  issueTitle,
  NEW_ISSUE_URL,
  reportFromState,
  scrubTraceText,
  traceInputs,
  type DiagnosticsState,
} from './diagnostics-report';
import { READ_TRACES_KEY } from './read-trace';
import type { ReadTrace } from './read-trace-core';

const NOW = Date.UTC(2026, 11, 21, 14, 3, 27);
const MIN = 60_000;
const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.86 Safari/537.36';
const EDGE_UA = `${CHROME_UA} Edg/131.0.2903.70`;
const SAFARI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15';

function state(overrides: Partial<DiagnosticsState> = {}): DiagnosticsState {
  return {
    now: NOW,
    manifestVersion: '1.1.6',
    userAgent: CHROME_UA,
    safariBuild: false,
    storage: { consent: { version: 99, grantedAt: 1 } },
    missingSiteAccess: new Set(),
    ...overrides,
  };
}

// ── Building ─────────────────────────────────────────────────────

test('report: every provider is listed, defaulting to shown with no reading', () => {
  const report = reportFromState(state());
  assert.equal(report.providers.length, 15);
  const claude = report.providers.find((p) => p.id === 'claude');
  assert.deepEqual(claude, {
    id: 'claude',
    name: 'Claude',
    enabled: true,
    readBy: 'extension',
    hasReading: false,
    readingAge: null,
    signedOut: false,
    backoffActive: false,
    siteAccess: 'not-applicable',
  });
  assert.equal(report.providers.find((p) => p.id === 'codex')?.readBy, 'mac-app');
});

test('report: reading age, sign-out, backoff and visibility come from storage', () => {
  const report = reportFromState(
    state({
      storage: {
        consent: { version: 99 },
        providerVisibility: { grok: { enabled: false, lastChangedAt: '2026-12-01T00:00:00Z' } },
        claudeSnapshot: { capturedAt: NOW - 3 * MIN },
        claudeAuth: 'unauthenticated',
        grokBackoff: { until: NOW + 5 * MIN, nextDelayMs: 600_000 },
        perplexityBackoff: { until: NOW - MIN, nextDelayMs: 600_000 },
        nativeSnapshots: { codex: { capturedAt: new Date(NOW - 2 * 60 * MIN).toISOString() } },
      },
    }),
  );
  const by = (id: string) => report.providers.find((p) => p.id === id);
  assert.equal(by('claude')?.readingAge, '3 min ago');
  assert.equal(by('claude')?.signedOut, true);
  assert.equal(by('grok')?.enabled, false);
  assert.equal(by('grok')?.backoffActive, true);
  assert.equal(by('perplexity')?.backoffActive, false, 'an expired backoff is not active');
  assert.equal(by('codex')?.readingAge, '2 h ago');
});

test('report: Safari build reports site access only for providers with sites', () => {
  const report = reportFromState(
    state({ safariBuild: true, userAgent: SAFARI_UA, missingSiteAccess: new Set(['leonardo'] as const) }),
  );
  const by = (id: string) => report.providers.find((p) => p.id === id);
  assert.equal(by('leonardo')?.siteAccess, 'missing');
  assert.equal(by('claude')?.siteAccess, 'granted');
  assert.equal(by('copilot')?.siteAccess, 'not-applicable');
  assert.equal(report.buildTarget, 'safari');
  assert.deepEqual(report.browser, { name: 'Safari', majorVersion: 18 });
});

test('report: Mac sync states', () => {
  const sync = (bridgeState: unknown) => reportFromState(state({ storage: { bridgeState } })).macSync;
  assert.deepEqual(sync(undefined), { kind: 'never' });
  assert.deepEqual(sync({ lastSuccessAt: null, lastBridgeSchemaVersion: null, lastMacAppVersion: null, status: [] }), {
    kind: 'never',
  });
  assert.deepEqual(
    sync({ lastSuccessAt: NOW - MIN, lastBridgeSchemaVersion: 2, lastMacAppVersion: '2.10.5', status: [] }),
    { kind: 'connected', macAppVersion: '2.10.5' },
  );
  assert.deepEqual(
    sync({ lastSuccessAt: NOW - 3 * 60 * MIN, lastBridgeSchemaVersion: 2, lastMacAppVersion: '2.10.5', status: [] }),
    { kind: 'not-recent', lastSync: '3 h ago' },
  );
  assert.deepEqual(
    sync({
      lastSuccessAt: null,
      lastBridgeSchemaVersion: 2,
      lastMacAppVersion: '2.10.5',
      status: [],
      lastHostError: { at: NOW - MIN, message: 'x' },
    }),
    { kind: 'error', error: 'host-refused' },
  );
});

test('ageText: coarse buckets', () => {
  assert.equal(ageText(20_000), 'just now');
  assert.equal(ageText(-5 * MIN), 'just now', 'a clock running behind is not "-5 min ago"');
  assert.equal(ageText(59 * MIN), '59 min ago');
  assert.equal(ageText(47 * 60 * MIN), '47 h ago');
  assert.equal(ageText(3 * 24 * 60 * MIN), '3 days ago');
});

test('browserFromUserAgent: Edge and Opera are not reported as Chrome', () => {
  assert.deepEqual(browserFromUserAgent(CHROME_UA), { name: 'Chrome', majorVersion: 131 });
  assert.deepEqual(browserFromUserAgent(EDGE_UA), { name: 'Edge', majorVersion: 131 });
  assert.deepEqual(browserFromUserAgent(`${CHROME_UA} OPR/115.0.0.0`), { name: 'Opera', majorVersion: 115 });
  assert.deepEqual(browserFromUserAgent('curl/8'), { name: 'Other', majorVersion: null });
});

// ── Formatting ───────────────────────────────────────────────────

test('format: readable header and one line per provider', () => {
  const text = formatDiagnosticsReport(
    reportFromState(
      state({ storage: { consent: { version: 99 }, claudeSnapshot: { capturedAt: NOW - 3 * MIN } } }),
    ),
  );
  assert.match(text, /^Tokenomics extension problem report\nCreated: 2026-12-21 14:03 UTC\n/);
  assert.match(text, /\nExtension: 1\.1\.6\n/);
  assert.match(text, /\nBrowser: Chrome 131\n/);
  assert.match(text, /\nBuild: Chrome\/Edge\n/);
  assert.match(text, /\nConsent: given\n/);
  assert.match(text, /\nMac app sync: never connected\n/);
  assert.match(text, /\n- Claude: shown, last reading 3 min ago\n/);
  assert.match(text, /\n- Codex CLI: shown, read by the Mac app, no reading\n/);
});

type In = { outcome: 'ok' | 'failed' | 'not-attempted'; at: number; trigger: string; steps: { step: string; result: string; ok?: boolean; detail?: string }[] };
const okStep = (step: string, detail?: string) => ({ step, result: 'ok', ok: true, ...(detail ? { detail } : {}) });

test('format: a failed read is listed and its first failing step is marked', () => {
  const text = formatDiagnosticsReport(
    reportFromState(
      state({
        traces: {
          leonardo: {
            last: {
              outcome: 'failed',
              at: NOW - 2 * MIN,
              trigger: 'alarm',
              steps: [
                { step: 'tab', result: 'ok', ok: true, detail: '1' },
                { step: 'balance', result: 'http-401', ok: false, detail: '88 ms' },
                { step: 'parse', result: 'skipped', ok: true },
              ],
            },
          },
        },
      }),
    ),
  );
  assert.match(
    text,
    /- Leonardo: .*\n  Last read \(2 min ago, alarm\): failed\n    1\. tab: ok \(1\)\n    2\. balance: http-401 \(88 ms\)  ← first failure\n    3\. parse: skipped\n/,
  );
  assert.equal(text.match(/first failure/g)?.length, 1);
});

test('format: a read that worked marks nothing (a tolerated 403 included), and the older failure is shown', () => {
  const report = reportFromState(
    state({
      traces: {
        perplexity: {
          last: { outcome: 'ok', at: NOW - MIN, trigger: 'alarm', steps: [{ step: 'quota', result: 'http-403', ok: true, detail: 'tolerated' }, okStep('store')] },
          failed: { outcome: 'failed', at: NOW - 3 * 60 * MIN, trigger: 'refresh', steps: [{ step: 'rate-limits', result: 'timeout', ok: false }] },
        },
      },
    }),
  );
  const text = formatDiagnosticsReport(report);
  assert.match(text, /- Perplexity: .*\n  Last read \(1 min ago, alarm\): worked\n    1\. quota: http-403 \(tolerated\)\n    2\. store: ok\n  Last failed read \(3 h ago, refresh\): failed\n    1\. rate-limits: timeout  ← first failure$/);
  assert.equal(text.match(/first failure/g)?.length, 1);
});

test('format: a read that stopped at a gate says "not attempted" and why; the last real read stays shown', () => {
  const report = reportFromState(
    state({
      traces: {
        claude: {
          last: { outcome: 'not-attempted', at: NOW - MIN, trigger: 'alarm', steps: [okStep('consent'), okStep('backoff'), { step: 'tab', result: 'no-tab', ok: true }] },
          attempt: { outcome: 'failed', at: NOW - 20 * MIN, trigger: 'alarm', steps: [okStep('consent'), { step: 'usage', result: 'http-403', ok: false }] },
        },
        grok: {
          last: { outcome: 'not-attempted', at: NOW - MIN, trigger: 'alarm', steps: [okStep('consent'), { step: 'backoff', result: 'backoff', ok: true }] },
          attempt: { outcome: 'failed', at: NOW - 6 * MIN, trigger: 'refresh', steps: [{ step: 'rate-limits', result: 'http-429', ok: false }] },
        },
      },
    }),
  );
  const text = formatDiagnosticsReport(report);
  assert.match(text, /- Claude: .*\n  Last read \(1 min ago, alarm\): not attempted \(no tab open\)\n  Last attempt \(20 min ago, alarm\): failed\n    1\. consent: ok\n    2\. usage: http-403  ← first failure\n/);
  assert.match(text, /- Grok: .*\n  Last read \(1 min ago, alarm\): not attempted \(waiting after a rate limit\)\n  Last attempt \(6 min ago, refresh\): failed\n    1\. rate-limits: http-429  ← first failure\n/);
  const claude = report.providers.find((p) => p.id === 'claude');
  assert.equal(claude?.lastRead?.outcome, 'not-attempted');
  assert.equal(claude?.lastRead?.ok, false);
  assert.equal(claude?.lastFailedRead, undefined, 'the failed attempt is not shown twice');
});

test('format: the mac-sync trace sits under the Mac app sync line', () => {
  const text = formatDiagnosticsReport(
    reportFromState(
      state({
        traces: {
          'mac-sync': {
            last: { outcome: 'failed', at: NOW, trigger: 'alarm', steps: [okStep('consent'), { step: 'host', result: 'sync-failed', ok: false, detail: 'no-host, 14 ms' }] },
          },
        },
      }),
    ),
  );
  assert.match(text, /\nMac app sync: never connected\n  Last sync \(just now, alarm\): failed\n    1\. consent: ok\n    2\. host: sync-failed \(no-host, 14 ms\)  ← first failure\n\nProviders:/);
});

test('format: only shown providers are listed unless asked; hidden ones are counted', () => {
  const report = reportFromState(
    state({ storage: { consent: { version: 99, grantedAt: 1 }, providerVisibility: { udio: { enabled: false }, suno: { enabled: false } } } }),
  );
  const text = formatDiagnosticsReport(report);
  assert.doesNotMatch(text, /- Udio:|- Suno:/);
  assert.match(text, /\(2 hidden providers not listed\)$/);
  assert.match(formatDiagnosticsReport(report, { includeHidden: true }), /- Udio: hidden/);
});

/** Eight readers with a last read and a last failed read each, every step list long: well past the link limit. */
function worstCase(broken: string) {
  const traces: Record<string, { last: In; failed: In }> = {};
  const readers = ['claude', 'chatgpt', 'midjourney', 'leonardo', 'elevenlabs', 'grok', 'perplexity', 'udio'];
  for (const id of readers) {
    const long = Array.from({ length: 9 }, (_, i) => okStep(`step-${i}`, `${100 + i} ms`));
    traces[id] = {
      last:
        id === broken
          ? { outcome: 'failed', at: NOW - MIN, trigger: 'alarm', steps: [...long.slice(0, 4), { step: 'usage', result: 'http-500', ok: false, detail: '88 ms' }, ...long.slice(4)] }
          : { outcome: 'ok', at: NOW - MIN, trigger: 'alarm', steps: long },
      failed: { outcome: 'failed', at: NOW - 5 * 60 * MIN, trigger: 'refresh', steps: [...long, { step: 'rate-limits', result: 'timeout', ok: false }] },
    };
  }
  return reportFromState(state({ traces: traces as DiagnosticsState['traces'] }));
}

test('githubIssueUrl: a worst-case report keeps the broken provider’s first failure, shrinking what worked first', () => {
  const report = worstCase('udio'); // last in the list: a plain cut from the end would lose it
  const text = formatDiagnosticsReport(report);
  assert.ok(encodeURIComponent(text).length > 6_000, 'the full text is too long for a link');
  const url = githubIssueUrl(report, text);
  assert.ok(url.length <= 6_000, `length ${url.length}`);
  const body = new URL(url).searchParams.get('body') ?? '';
  assert.match(body, /- Udio: .*\n  Last read \(1 min ago, alarm\): failed\n(    \d\. .*\n){4}    5\. usage: http-500 \(88 ms\)  ← first failure\n/);
  assert.match(body, /- Claude: .*\n  Last read \(1 min ago, alarm\): worked\n/, 'a read that worked keeps its one-line summary');
  assert.doesNotMatch(body, /- Claude: .*\n  Last read .*\n    1\. step-0/, 'but not its steps');
  assert.match(body, /shortened to fit the link/);
  assert.match(body, /^Tokenomics extension problem report\n/m);
});

test('githubIssueUrl: even a tiny limit never cuts the header or the first failure before spare lines', () => {
  const report = worstCase('claude');
  const url = githubIssueUrl(report, formatDiagnosticsReport(report), 2_500);
  assert.ok(url.length <= 2_500);
  const body = new URL(url).searchParams.get('body') ?? '';
  assert.match(body, /usage: http-500 \(88 ms\)  ← first failure/);
  assert.match(body, /Mac app sync:/);
});

test('build: traces stored by the background reach the report (and a cleared store leaves none)', async () => {
  resetMockBrowser();
  (globalThis as any).browser.runtime.getManifest = () => ({ version: '1.1.6' });
  const at = Math.floor(Date.now() / MIN) * MIN;
  const claude: ReadTrace = {
    provider: 'claude',
    trigger: 'alarm',
    at,
    ms: 412,
    outcome: 'failed',
    ok: false,
    steps: [
      { step: 'consent', result: 'ok' },
      { step: 'tab', result: 'ok', detail: 2 },
      { step: 'usage', result: 'http-403', ms: 88 },
      { step: 'parse', result: 'skipped' },
    ],
  };
  mockLocal.data[READ_TRACES_KEY] = { last: { claude }, failed: {} };
  const report = await buildDiagnosticsReport();
  const read = report.providers.find((p) => p.id === 'claude')?.lastRead;
  assert.deepEqual(read?.steps, [
    { step: 'consent', result: 'ok', ok: true },
    { step: 'tab', result: 'ok', ok: true, detail: '2' },
    { step: 'usage', result: 'http-403', ok: false, detail: '88 ms' },
    { step: 'parse', result: 'skipped', ok: true },
  ]);
  assert.equal(read?.ok, false);
  delete mockLocal.data[READ_TRACES_KEY];
  assert.equal((await buildDiagnosticsReport()).providers.find((p) => p.id === 'claude')?.lastRead, undefined);
  assert.deepEqual(traceInputs({}), {});
});

// ── Nothing personal gets out ────────────────────────────────────

test('report: no usage values, plans, emails, ids, tokens, cookies, URLs or keys reach the text or the link', () => {
  const FAKE_EMAIL = 'pat.example@example.com';
  const FAKE_TOKEN = 'eyFAKEFAKEFAKEtoken.payloadFAKEFAKE.signatureFAKE';
  // Built in two parts so GitHub's secret scanner doesn't read this fake as a real Stripe key.
  const FAKE_KEY = 'sk_' + 'test_FAKEFAKEFAKEFAKEFAKE0000';
  const FAKE_ORG = 'org-fake-0f0f0f0f-1111-2222-3333-444444444444';
  const FAKE_COOKIE = 'sessionKey=sk-ant-sid01-FAKEFAKEFAKEFAKE';
  const FAKE_URL = 'https://claude.ai/api/organizations/0f0f0f0f-1111/usage';
  const report = reportFromState(
    state({
      manifestVersion: `1.1.6 ${FAKE_EMAIL}`,
      storage: {
        consent: { version: 99, email: FAKE_EMAIL },
        claudeSnapshot: {
          provider: 'claude',
          capturedAt: NOW - MIN,
          planLabel: 'Max 20x',
          shortWindow: { label: 'Session', utilization: 73.4, resetsAt: '2026-12-21T16:00:00Z' },
          longWindow: { label: 'Weekly', utilization: 41.25, resetsAt: '2026-12-25T16:00:00Z' },
          extras: { orgId: FAKE_ORG, email: FAKE_EMAIL, usageCredits: { used: 12.34, limit: 50, currency: 'USD' } },
        },
        claudeAuth: 'unauthenticated',
        elevenLabsApiKey: FAKE_KEY,
        leonardoIdToken: FAKE_TOKEN,
        cookies: FAKE_COOKIE,
        bridgeState: {
          lastSuccessAt: NOW - MIN,
          lastBridgeSchemaVersion: 2,
          lastMacAppVersion: `2.10.5; ${FAKE_TOKEN}`,
          status: [{ ts: NOW, level: 'ok', message: `${FAKE_URL} ${FAKE_EMAIL}` }],
          lastHostError: { at: NOW - 10 * MIN, message: FAKE_TOKEN },
        },
        nativeSnapshots: { codex: { capturedAt: new Date(NOW).toISOString(), planLabel: 'FakePlanPro', accountEmail: FAKE_EMAIL } },
      },
      traces: {
        claude: {
          last: {
            outcome: 'failed',
            at: NOW - MIN,
            trigger: `alarm ${FAKE_EMAIL}`,
            steps: [
              { step: `GET ${FAKE_URL}`, result: `HTTP 401 for ${FAKE_EMAIL}` },
              { step: 'read cookie', result: FAKE_COOKIE },
              { step: 'auth', result: `Bearer ${FAKE_TOKEN}` },
              { step: 'key', result: FAKE_KEY, detail: FAKE_ORG },
              { step: 'parse', result: 'session at 73.4% weekly 41%' },
            ],
          },
        },
      },
    }),
  );
  const text = formatDiagnosticsReport(report);
  const link = decodeURIComponent(githubIssueUrl(report, text));

  const forbidden = [
    FAKE_EMAIL,
    'example.com',
    FAKE_TOKEN,
    'eyFAKE',
    FAKE_KEY,
    'sk_test',
    FAKE_ORG,
    '0f0f0f0f',
    'sessionKey',
    'sk-ant',
    FAKE_URL,
    '/api/organizations',
    'Max 20x',
    'FakePlanPro',
    '73.4',
    '41.25',
    '41%',
    '12.34',
    'USD',
    'Session',
    'Weekly',
  ];
  for (const output of [text, link, JSON.stringify(report)]) {
    for (const value of forbidden) {
      assert.ok(!output.includes(value), `"${value}" leaked into:\n${output}`);
    }
  }
  // Still useful: the status code and the host survive the scrub.
  assert.match(text, /HTTP 401/);
  assert.match(text, /claude\.ai/);
  assert.equal(report.extensionVersion, 'unknown', 'a version carrying other text is dropped');
});

test('scrubTraceText: keeps step names and status codes, caps length', () => {
  assert.equal(scrubTraceText('fetch usage: HTTP 429'), 'fetch usage: HTTP 429');
  assert.equal(scrubTraceText('x'.repeat(10) + ' ' + 'y '.repeat(100)).length <= 120, true);
});

// ── GitHub issue link ────────────────────────────────────────────

test('githubIssueUrl: title and body are filled in and encoded', () => {
  const report = reportFromState(state({ userAgent: SAFARI_UA, safariBuild: true }));
  assert.equal(issueTitle(report), 'Extension 1.1.6 (Safari): ');
  const url = githubIssueUrl(report, 'line one\nline & two');
  assert.ok(url.startsWith(`${NEW_ISSUE_URL}?title=Extension%201.1.6%20(Safari)%3A%20&body=`));
  const body = new URL(url).searchParams.get('body') ?? '';
  assert.match(body, /line one\nline & two/);
});

test('githubIssueUrl: text the user saw goes in as is when it fits; else it is rebuilt from the report', () => {
  const report = reportFromState(state());
  const url = githubIssueUrl(report, 'short text');
  assert.equal(new URL(url).searchParams.get('body')?.includes('short text'), true);
  const long = Array.from({ length: 400 }, (_, i) => `- line ${i}: ✓ some text that needs encoding`).join('\n');
  const rebuilt = new URL(githubIssueUrl(report, long, 6_000)).searchParams.get('body') ?? '';
  assert.match(rebuilt, /^Tokenomics extension problem report/m);
  assert.match(rebuilt, /shortened to fit the link/);
});

// ── Gathering ────────────────────────────────────────────────────

test('buildDiagnosticsReport: reads the manifest version and storage', async () => {
  resetMockBrowser();
  mockLocal.data['claudeSnapshot'] = { capturedAt: Date.now() - 5 * MIN };
  const runtime = (globalThis as any).browser.runtime;
  runtime.getManifest = () => ({ version: '1.1.6' });
  const report = await buildDiagnosticsReport();
  assert.equal(report.extensionVersion, '1.1.6');
  assert.equal(report.consentGiven, true);
  assert.equal(report.buildTarget, 'chromium');
  assert.equal(report.providers.find((p) => p.id === 'claude')?.readingAge, '5 min ago');
});

test('build: a hostile stored readTraces blob never reaches the report text or the link', async () => {
  resetMockBrowser();
  (globalThis as any).browser.runtime.getManifest = () => ({ version: '1.1.6' });
  const EMAIL = 'pat.example@example.com';
  const TOKEN = 'eyFAKEFAKEFAKEtoken.payloadFAKEFAKE.signatureFAKE';
  const URL_WITH_ID = 'https://claude.ai/api/organizations/0f0f0f0f-1111-2222-3333-444444444444/usage';
  const hostile = (provider: string) => ({
    provider,
    trigger: 'alarm',
    at: Date.now(),
    ms: 10,
    outcome: 'failed',
    ok: false,
    plan: 'Max 20x',
    email: EMAIL,
    steps: [
      { step: 'usage', result: 'http-403', detail: EMAIL, ms: TOKEN, body: TOKEN },
      { step: URL_WITH_ID, result: 'ok' },
      { step: 'parse', result: `Error: ${EMAIL}` },
      { step: 'sign-in', result: 'signed-out', detail: 'Max 20x', tolerated: TOKEN },
    ],
  });
  mockLocal.data[READ_TRACES_KEY] = {
    last: { claude: hostile('claude'), grok: hostile('claude'), [EMAIL]: hostile(EMAIL), ['__proto__']: hostile('udio') },
    attempt: TOKEN,
    failed: { perplexity: { ...hostile('perplexity'), outcome: 'ok' } },
    extra: { claude: hostile('claude') },
  };
  const report = await buildDiagnosticsReport();
  const text = formatDiagnosticsReport(report, { includeHidden: true });
  const link = decodeURIComponent(githubIssueUrl(report, text));
  for (const output of [text, link, JSON.stringify(report)]) {
    for (const bad of [EMAIL, 'example.com', TOKEN, 'eyFAKE', '0f0f0f0f', 'Max 20x', 'organizations/']) {
      assert.ok(!output.includes(bad), `"${bad}" leaked`);
    }
  }
  // What survived is the known vocabulary only.
  assert.deepEqual(
    report.providers.find((p) => p.id === 'claude')?.lastRead?.steps.map((s) => `${s.step} ${s.result}`),
    ['usage http-403', 'sign-in signed-out'],
  );
  assert.equal(report.providers.find((p) => p.id === 'grok')?.lastRead, undefined, 'filed under the wrong provider');
  assert.equal(report.providers.find((p) => p.id === 'perplexity')?.lastFailedRead, undefined, 'ok/outcome mismatch is dropped');
});
