import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { memoryArea } from '../secrets';
import { appendProgress, clearProgress, previousRunReport, PROGRESS_STORAGE_KEY, startProgress } from './progress';

test('self-test progress: a run that stopped is shown with its last finished line first', async () => {
  const area = memoryArea();
  await startProgress(area, 'Tokenomics self-test, 2026-12-06T10:00:00.000Z');
  await appendProgress(area, 'page.idb.cryptoKey.put: ok — stored (1 ms)');
  await appendProgress(area, 'started: worker key-store checks (CryptoKey in IndexedDB)');
  assert.deepEqual(await previousRunReport(area), [
    'Previous run stopped after: started: worker key-store checks (CryptoKey in IndexedDB)',
    '  Tokenomics self-test, 2026-12-06T10:00:00.000Z',
    '  page.idb.cryptoKey.put: ok — stored (1 ms)',
    '  started: worker key-store checks (CryptoKey in IndexedDB)',
    '',
  ]);
});

test('self-test progress: a finished run is cleared, so nothing is shown next time', async () => {
  const area = memoryArea();
  await startProgress(area, 'header');
  await appendProgress(area, 'line');
  await clearProgress(area);
  assert.deepEqual(await previousRunReport(area), []);
});

test('self-test progress: a new run replaces the old log', async () => {
  const area = memoryArea();
  await startProgress(area, 'old header');
  await appendProgress(area, 'old line');
  await startProgress(area, 'new header');
  assert.deepEqual((await area.get(PROGRESS_STORAGE_KEY))[PROGRESS_STORAGE_KEY], ['new header']);
});

test('self-test progress: a damaged log is ignored, not shown or thrown', async () => {
  const area = memoryArea();
  await area.set({ [PROGRESS_STORAGE_KEY]: 'not a list' });
  assert.deepEqual(await previousRunReport(area), []);
  await area.set({ [PROGRESS_STORAGE_KEY]: [1, 'kept', null] });
  assert.equal((await previousRunReport(area))[0], 'Previous run stopped after: kept');
  await appendProgress(area, 'next');
  assert.deepEqual((await area.get(PROGRESS_STORAGE_KEY))[PROGRESS_STORAGE_KEY], ['kept', 'next']);
});
