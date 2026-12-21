import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { clearHeldReadings, holdForReadNow, readWordResult, tracePageReads } from './page-read-trace';
import { firstFailureIndex, sanitizeStep, setTraceSink, type ReadTrace } from './read-trace-core';
import { askPageReadersToReadNow, createPageReadWaiters } from './page-readers';
import type { PageReadSummary } from './page-readers';

const GEMINI = 'https://gemini.google.com/*' as const;
const SUNO = 'https://suno.com/*' as const;

function traced(summary: PageReadSummary): ReadTrace[] {
  const seen: ReadTrace[] = [];
  setTraceSink((t) => seen.push(t));
  try {
    tracePageReads(summary, 'refresh', 1_000, () => 1_250);
  } finally {
    setTraceSink(null);
  }
  return seen;
}

const line = (t: ReadTrace | undefined) => t?.steps.map((s) => `${s.step} ${s.result}${s.detail !== undefined ? ` (${s.detail})` : ''}`);
const firstFailure = (t: ReadTrace | undefined) => (t ? t.steps[firstFailureIndex(t) ?? -1]?.step : undefined);

test('gemini: a read-now that landed is an ok trace built from the tab’s outcome', () => {
  const [gemini] = traced({
    asked: 1,
    answered: 1,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [
      { pattern: GEMINI, tabId: 7, result: 'answered', outcome: { site: 'gemini', consent: true, mainWorld: 'answered', read: 'ok', relay: 'ok' } },
    ],
  });
  assert.equal(gemini?.provider, 'geminiConsumer');
  assert.equal(gemini?.trigger, 'refresh');
  assert.equal(gemini?.ms, 250);
  assert.equal(gemini?.ok, true);
  assert.deepEqual(line(gemini), ['tabs ok (1)', 'ask ok', 'page-consent ok', 'main-world ok', 'read ok', 'relay ok']);
});

test('gemini: no tab open is not a failure — `tabs no-tab`, not attempted (the cookie readers’ rule)', () => {
  const [gemini] = traced({ asked: 0, answered: 0, queries: [{ pattern: GEMINI, found: 0 }], tabs: [] });
  assert.equal(gemini?.outcome, 'not-attempted');
  assert.deepEqual(line(gemini), ['tabs no-tab']);
  assert.equal(firstFailure(gemini), undefined);
  // Also when Safari's URL query came back empty and the all-tabs fallback found none.
  const [fallback] = traced({ asked: 0, answered: 0, queries: [{ pattern: GEMINI, found: 0, fallback: { total: 4, withUrl: 2 } }], tabs: [] });
  assert.deepEqual(line(fallback), ['tabs no-tab']);
  assert.equal(fallback?.outcome, 'not-attempted');
});

test('gemini: a lookup that threw with no fallback is a failure; a fallback that found the tab is not', () => {
  const [failed] = traced({ asked: 0, answered: 0, queries: [{ pattern: GEMINI, found: 0, error: 'Error: no tabs api' }], tabs: [] });
  assert.equal(failed?.ok, false);
  assert.deepEqual(line(failed), ['tabs error']);
  const [found] = traced({
    asked: 1,
    answered: 1,
    queries: [{ pattern: GEMINI, found: 1, error: 'Error: query failed', fallback: { total: 3, withUrl: 3 } }],
    tabs: [{ pattern: GEMINI, tabId: 7, result: 'answered', outcome: { site: 'gemini', consent: true, read: 'ok', relay: 'ok' } }],
  });
  assert.equal(found?.ok, true);
  assert.equal(line(found)?.[0], 'tabs ok (1)');
});

test('gemini: a reading that arrived during the read-now is folded into its trace (one read, one trace)', () => {
  clearHeldReadings();
  holdForReadNow('gemini', 7, [
    { step: 'consent', result: 'ok' },
    { step: 'store', result: 'store-failed' },
  ]);
  const [gemini] = traced({
    asked: 1,
    answered: 1,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [{ pattern: GEMINI, tabId: 7, result: 'answered', outcome: { site: 'gemini', consent: true, read: 'ok', relay: 'ok' } }],
  });
  assert.deepEqual(line(gemini), ['tabs ok (1)', 'ask ok', 'page-consent ok', 'read ok', 'relay ok', 'store store-failed']);
  assert.equal(gemini?.ok, false, 'the reading arrived but was not kept');
  assert.equal(firstFailure(gemini), 'store');
  // Taken once: the next read-now of that tab doesn't repeat it.
  const [again] = traced({
    asked: 1,
    answered: 1,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [{ pattern: GEMINI, tabId: 7, result: 'answered', outcome: { site: 'gemini', consent: true, read: 'ok', relay: 'ok' } }],
  });
  assert.equal(again?.ok, true);
  assert.equal(line(again)?.length, 5);
});

test('privacy: a private tab leaves no trace of itself — no count, no step, no label', async () => {
  const tabs = {
    async query() {
      return [{ id: 4, incognito: true, url: 'https://suno.com/create' }];
    },
    async sendMessage() {
      return undefined;
    },
  };
  const summary = await askPageReadersToReadNow(tabs, createPageReadWaiters(), { timeoutMs: 10, patterns: [SUNO] });
  const [suno] = traced(summary);
  assert.equal(suno?.outcome, 'not-attempted');
  assert.deepEqual(line(suno), ['tabs no-tab']);
  assert.ok(!JSON.stringify(suno).includes('incognito'));
  assert.equal(sanitizeStep({ step: 'tab', result: 'skipped', detail: 'incognito' })?.detail, undefined, 'not an allowed label any more');
});

test('gemini: the site refused the in-page request; the first failure is the read', () => {
  const [gemini] = traced({
    asked: 1,
    answered: 1,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [
      {
        pattern: GEMINI,
        tabId: 7,
        result: 'answered',
        outcome: { site: 'gemini', consent: true, mainWorld: 'answered', read: 'http-400', relay: 'skipped', error: 'Error: secret page text' },
      },
    ],
  });
  assert.equal(gemini?.ok, false);
  assert.deepEqual(line(gemini), ['tabs ok (1)', 'ask ok', 'page-consent ok', 'main-world ok', 'read http-400', 'relay skipped']);
  assert.equal(firstFailure(gemini), 'read');
  assert.ok(!JSON.stringify(gemini).includes('secret'), 'the error label is not carried over');
});

const unrepaired = (detail: string, result: 'timeout' | 'send-failed' = 'timeout') =>
  traced({
    asked: 1,
    answered: 0,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [
      result === 'timeout'
        ? { pattern: GEMINI, tabId: 7, result, reattach: { before: 'no ping answer', attached: 'none', detail } }
        : { pattern: GEMINI, tabId: 7, result, error: 'Error: Could not establish connection', reattach: { before: 'send-failed: Error: x', attached: 'none', detail } },
    ],
  })[0];

test('repair: a silent tab that can’t be repaired for a gate reason is not attempted, never inject-failed', () => {
  for (const [detail, gate] of [['no access', 'no-access'], ['no consent', 'no-consent'], ['tab not loaded', 'tab-not-ready'], ['tab frozen', 'tab-not-ready']] as const) {
    const gemini = unrepaired(detail);
    assert.deepEqual(line(gemini), ['tabs ok (1)', 'ping no-answer', `reattach ${gate}`], detail);
    assert.equal(gemini?.outcome, 'not-attempted', detail);
    assert.equal(firstFailure(gemini), undefined, detail);
  }
});

test('repair: out of repairs, or scripts that won\u2019t go in, ask for a reload of the tab', () => {
  const limited = unrepaired('repair limit');
  assert.deepEqual(line(limited), ['tabs ok (1)', 'ping no-answer', 'reattach needs-reload']);
  assert.equal(limited?.outcome, 'failed');
  assert.equal(firstFailure(limited), 'reattach', 'the settings line shows the reload advice');
  const slow = unrepaired('TimeoutError: re-attach took longer than 3000 ms', 'send-failed');
  assert.deepEqual(line(slow)?.slice(-1), ['reattach timeout']);
  assert.deepEqual(line(unrepaired('Error: Cannot access contents of the page'))?.slice(-1), ['reattach needs-reload']);
});

test('repair: repaired and still silent asks for a reload too', () => {
  const [silent] = traced({
    asked: 1,
    answered: 0,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [{ pattern: GEMINI, tabId: 7, result: 'timeout', reattach: { before: 'no ping answer', attached: 'all', detail: 'all scripts' } }],
  });
  assert.deepEqual(line(silent), ['tabs ok (1)', 'ping no-answer', 'reattach ok', 'ask needs-reload']);
  assert.equal(firstFailure(silent), 'ask');
});

test('repair: ping → reattach → ask, and a live copy’s ping is recorded', () => {
  const [repaired] = traced({
    asked: 1,
    answered: 1,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [
      {
        pattern: GEMINI,
        tabId: 7,
        result: 'answered',
        outcome: { site: 'gemini', consent: true, mainWorld: 'answered', read: 'ok', relay: 'ok' },
        reattach: { before: 'no ping answer', attached: 'all', detail: 'all scripts' },
      },
    ],
  });
  assert.deepEqual(line(repaired), ['tabs ok (1)', 'ping no-answer', 'reattach ok', 'ask ok', 'page-consent ok', 'main-world ok', 'read ok', 'relay ok']);
  assert.equal(repaired?.outcome, 'ok');
  const [live] = traced({
    asked: 1,
    answered: 0,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [{ pattern: GEMINI, tabId: 7, ping: 'answered', result: 'timeout' }],
  });
  assert.deepEqual(line(live), ['tabs ok (1)', 'ping ok', 'ask timeout']);
  assert.equal(firstFailure(live), 'ask', 'a live but slow tab: the read timed out');
});

test('suno and gemini asked together give one trace each; skipped tabs say why', () => {
  const traces = traced({
    asked: 1,
    answered: 0,
    queries: [
      { pattern: GEMINI, found: 1 },
      { pattern: SUNO, found: 2 },
    ],
    tabs: [
      { pattern: SUNO, tabId: 3, result: 'send-failed', error: 'Error: Could not establish connection' },
      { pattern: SUNO, tabId: null, result: 'skipped', reason: 'no-id' },
      { pattern: GEMINI, tabId: 7, result: 'answered', outcome: { site: 'gemini', consent: false, read: 'none', relay: 'skipped' } },
    ],
  });
  assert.deepEqual(traces.map((t) => t.provider), ['geminiConsumer', 'suno']);
  assert.deepEqual(line(traces[0]), ['tabs ok (1)', 'ask ok', 'page-consent no-consent', 'read skipped', 'relay skipped']);
  assert.deepEqual(line(traces[1]), ['tabs ok (2)', 'ask no-answer', 'tab skipped (no-id)']);
});

test('read words map to the trace vocabulary; anything unknown is `error`', () => {
  assert.equal(readWordResult('http-502'), 'http-502');
  assert.equal(readWordResult('no-tokens'), 'signed-out');
  assert.equal(readWordResult('gated'), 'no-consent');
  assert.equal(readWordResult('parse-empty'), 'bad-shape');
  assert.equal(readWordResult('invalid'), 'error');
  assert.equal(readWordResult('person@example.com'), 'error');
});

test('gemini: a read-now that timed out after its reading was stored worked; the late answer is only noted', () => {
  clearHeldReadings();
  holdForReadNow('gemini', 7, [
    { step: 'consent', result: 'ok' },
    { step: 'store', result: 'ok' },
    { step: 'sync', result: 'ok', detail: 'scheduled' },
  ]);
  const [gemini] = traced({
    asked: 1,
    answered: 0,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [{ pattern: GEMINI, tabId: 7, result: 'timeout' }],
  });
  assert.equal(gemini?.outcome, 'ok');
  assert.deepEqual(line(gemini), ['tabs ok (1)', 'ask timeout', 'store ok', 'sync ok (scheduled)']);
  assert.equal(gemini?.steps[1]?.tolerated, true);
  // Without a stored reading the same timeout is a failure.
  const [plain] = traced({ asked: 1, answered: 0, queries: [{ pattern: GEMINI, found: 1 }], tabs: [{ pattern: GEMINI, tabId: 7, result: 'timeout' }] });
  assert.equal(plain?.outcome, 'failed');
  assert.equal(firstFailure(plain), 'ask');
});

// ── one-shot reads (one-shot.ts) ─────────────────────────────────────────────

function oneShotTab(read: string, relay: 'ok' | 'skipped' | 'failed' = read === 'ok' ? 'ok' : 'skipped') {
  return traced({
    asked: 1,
    answered: 1,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [
      {
        pattern: GEMINI,
        tabId: 7,
        result: 'answered',
        via: 'one-shot',
        outcome: { site: 'gemini', consent: true, read, relay },
        reattach: { before: 'no ping answer', attached: 'none', detail: 'not injected' },
      },
    ],
  })[0];
}

test('one-shot: a tab read from the background is a healthy read (the silent copy is only noted)', () => {
  const ok = oneShotTab('ok');
  assert.deepEqual(line(ok), ['tabs ok (1)', 'ping no-answer', 'one-shot ok']);
  assert.equal(ok?.outcome, 'ok');
  assert.equal(firstFailure(ok), undefined);
});

test('one-shot: only a read that can’t run in the tab asks for a reload; signed out and backoff say so', () => {
  const cannot = oneShotTab('cannot-run');
  assert.deepEqual(line(cannot)?.slice(-1), ['one-shot needs-reload']);
  assert.equal(firstFailure(cannot), 'one-shot');
  assert.deepEqual(line(oneShotTab('no-tokens'))?.slice(-1), ['one-shot signed-out']);
  const limited = oneShotTab('rate-limited');
  assert.deepEqual(line(limited)?.slice(-1), ['one-shot backoff']);
  assert.equal(limited?.outcome, 'not-attempted');
  assert.equal(oneShotTab('ok', 'failed')?.outcome, 'failed');
});

test('one-shot: no site access asks to allow it (a gate), and a tab gone to another site is skipped', () => {
  const noAccess = oneShotTab('no-access');
  assert.deepEqual(line(noAccess)?.slice(-1), ['one-shot no-access']);
  assert.equal(noAccess?.outcome, 'not-attempted');
  assert.deepEqual(line(oneShotTab('wrong-site'))?.slice(-1), ['one-shot skipped']);
});
