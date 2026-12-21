import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readWordResult, tracePageReads } from './page-read-trace';
import { firstFailureIndex, setTraceSink, type ReadTrace } from './read-trace-core';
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

test('gemini: no tab open ends at `tabs no-tab`', () => {
  const [gemini] = traced({ asked: 0, answered: 0, queries: [{ pattern: GEMINI, found: 0 }], tabs: [] });
  assert.equal(gemini?.ok, false);
  assert.deepEqual(line(gemini), ['tabs no-tab']);
  assert.equal(firstFailure(gemini), 'tabs');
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

test('gemini: a silent tab that could not be repaired (no access) names the repair', () => {
  const [gemini] = traced({
    asked: 1,
    answered: 0,
    queries: [{ pattern: GEMINI, found: 1 }],
    tabs: [{ pattern: GEMINI, tabId: 7, result: 'timeout', reattach: { before: 'timeout', attached: 'none', detail: 'no access' } }],
  });
  assert.deepEqual(line(gemini), ['tabs ok (1)', 'ask no-answer', 'reattach no-access']);
  assert.equal(firstFailure(gemini), 'ask');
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
      { pattern: SUNO, tabId: null, result: 'skipped', reason: 'incognito' },
      { pattern: GEMINI, tabId: 7, result: 'answered', outcome: { site: 'gemini', consent: false, read: 'none', relay: 'skipped' } },
    ],
  });
  assert.deepEqual(traces.map((t) => t.provider), ['geminiConsumer', 'suno']);
  assert.deepEqual(line(traces[0]), ['tabs ok (1)', 'ask ok', 'page-consent no-consent', 'read skipped', 'relay skipped']);
  assert.deepEqual(line(traces[1]), ['tabs ok (2)', 'ask no-answer', 'tab skipped (incognito)']);
});

test('read words map to the trace vocabulary; anything unknown is `error`', () => {
  assert.equal(readWordResult('http-502'), 'http-502');
  assert.equal(readWordResult('no-tokens'), 'signed-out');
  assert.equal(readWordResult('gated'), 'no-consent');
  assert.equal(readWordResult('parse-empty'), 'bad-shape');
  assert.equal(readWordResult('invalid'), 'error');
  assert.equal(readWordResult('person@example.com'), 'error');
});
