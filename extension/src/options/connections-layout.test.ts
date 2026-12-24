import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { companyByKey, companyStatus, KINDS, layoutConnections, orderFromItems, poolStatus, rowFix } from './connections-layout';
import type { ProviderDiagnostics } from '../diagnostics-report';
import { PROVIDERS, type ProviderId } from '../types';
import { effectiveOrder } from '../provider-order';

const ORDER = effectiveOrder(undefined);
const all = () => true;
const keys = (items: { key: string }[]) => items.map((i) => i.key);

function diag(id: ProviderId, over: Partial<ProviderDiagnostics> = {}): ProviderDiagnostics {
  const mac = ['codex', 'gemini', 'copilot', 'cursor', 'grokBot'].includes(id);
  return {
    id,
    name: id,
    enabled: true,
    readBy: mac ? 'mac-app' : 'extension',
    ...(mac ? { macAppConnected: true } : {}),
    hasReading: true,
    readingAge: '3 min ago',
    signedOut: false,
    backoffActive: false,
    siteAccess: 'not-applicable',
    ...over,
  };
}

test('grouping on: a company with two pools is one row, at its first pool’s place', () => {
  const { inPopup, more } = layoutConnections(ORDER, all, true);
  assert.deepEqual(keys(inPopup).slice(0, 3), ['claude', 'openai', 'google']);
  assert.ok(keys(inPopup).includes('xai'));
  assert.ok(!keys(inPopup).some((k) => ['chatgpt', 'codex', 'gemini', 'geminiConsumer', 'grok', 'grokBot'].includes(k)));
  assert.equal(more.length, 0);
});

test('grouping off: every pool is its own row, pairs side by side', () => {
  const k = keys(layoutConnections(ORDER, all, false).inPopup);
  assert.equal(k.length, PROVIDERS.length);
  assert.equal(Math.abs(k.indexOf('chatgpt') - k.indexOf('codex')), 1);
});

test('off services go to More services by kind, in kind order; a company counts as shown while either pool is', () => {
  const off = new Set<ProviderId>(['udio', 'suno', 'copilot', 'perplexity', 'codex']);
  const layout = layoutConnections(ORDER, (id) => !off.has(id), true);
  assert.ok(keys(layout.inPopup).includes('openai'), 'ChatGPT still on keeps the company row shown');
  assert.deepEqual(
    layout.more.map((g) => [g.label, keys(g.items)]),
    [
      ['Coding tools', ['copilot']],
      ['Music & voice', ['suno', 'udio']],
      ['Search & assistants', ['perplexity']],
    ],
  );
  const bothOff = layoutConnections(ORDER, (id) => id !== 'grok' && id !== 'grokBot', true);
  assert.deepEqual(keys(bothOff.more.find((g) => g.label === 'Search & assistants')?.items ?? []), ['xai']);
  assert.deepEqual(KINDS.flatMap((k) => k.ids).sort(), [...PROVIDERS].sort(), 'every provider has a kind');
});

test('reordering shown rows keeps off services in their slots, so turning one back on returns it there', () => {
  const off = (id: ProviderId) => id !== 'cursor';
  const before = layoutConnections(ORDER, off, false).inPopup;
  const moved = [...before.slice(1), before[0]!]; // claude to the end
  const next = orderFromItems(moved, ORDER);
  assert.equal(next.indexOf('cursor'), ORDER.indexOf('cursor'));
  assert.equal(next.at(-1), 'claude');
});

test('company status: the pool that needs something, by short name, with only its icon', () => {
  const openai = companyByKey('openai')!;
  const facts = { chatgpt: diag('chatgpt'), codex: diag('codex', { hasReading: false, readingAge: null, macAppConnected: false }) };
  assert.deepEqual(companyStatus(openai, facts, all), { text: 'Codex needs the Mac app', sources: ['mac'], attention: true });
  const xai = companyByKey('xai')!;
  const grok = { grok: diag('grok'), grokBot: diag('grokBot', { hasReading: false, readingAge: null, macAppConnected: false }) };
  assert.equal(companyStatus(xai, grok, all).text, 'Grok Bot needs the Mac app and Cursor');
  const fine = { chatgpt: diag('chatgpt'), codex: diag('codex') };
  assert.deepEqual(companyStatus(openai, fine, all), { text: '2 connected', sources: ['browser', 'mac'], attention: false });
  assert.match(companyStatus(openai, fine, (id) => id === 'chatgpt').text, /^ChatGPT only · /);
});

test('pool status: browser or Mac source, brighter when something is needed', () => {
  assert.deepEqual(poolStatus(diag('claude'), 'Last read 3 min ago'), { text: 'Last read 3 min ago', sources: ['browser'], attention: false });
  const codex = diag('codex', { hasReading: false, readingAge: null, macAppConnected: false });
  assert.equal(poolStatus(codex, 'Needs the Mac app').attention, true);
});

test('moving a company row keeps its pools in the order they had', () => {
  const order = ['suno', 'codex', 'chatgpt', 'claude'] as ProviderId[];
  const items = layoutConnections(effectiveOrder(order), all, true).inPopup;
  const openai = items.find((i) => i.key === 'openai')!;
  const moved = [openai, ...items.filter((i) => i !== openai)];
  const next = orderFromItems(moved, effectiveOrder(order));
  assert.deepEqual(next.slice(0, 2), ['codex', 'chatgpt']);
});

test('rowFix: a pool that can be read has none; one that can’t shows its fix in place of the switch', () => {
  assert.equal(rowFix(diag('chatgpt'), 'ok'), null);
  assert.deepEqual(rowFix(diag('chatgpt'), 'missing'), { kind: 'allow' });
  const fix = rowFix(diag('codex', { hasReading: false, readingAge: null, macAppConnected: false }), 'ok');
  assert.equal(fix?.kind, 'link');
  assert.equal(fix?.kind === 'link' && fix.label, 'Get the Mac app');
  const signedOut = rowFix(diag('chatgpt', { hasReading: false, readingAge: null, signedOut: true }), 'ok');
  assert.equal(signedOut?.kind === 'link' && signedOut.label, 'Sign in');
  // A stale reading still shows, so a signed-out pool with one keeps its switch.
  assert.equal(rowFix(diag('chatgpt', { signedOut: true }), 'ok'), null);
});
