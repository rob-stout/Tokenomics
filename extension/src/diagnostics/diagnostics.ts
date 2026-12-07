/**
 * Self-test page (diagnostics/diagnostics.html), only in `--diagnostics`
 * builds. Runs the checks here and in the background and prints one plain
 * report, so nobody has to paste code into Safari's Web Inspector.
 *
 * Order matters: a CryptoKey put can freeze the whole Safari extension
 * process (page and background alike), so the "main" checks run first (page,
 * then background), then the key-store checks: the page's first, then the
 * background's, and those only once the background has reported that it is
 * not a service worker. Every line is saved to storage.local as it finishes
 * (progress.ts) and a stopped run is shown again on the next load.
 */

import browser from 'webextension-polyfill';
import type { ExtensionMessage, ExtensionResponse } from '../messages';
import { withTimeout } from '../timeout';
import { SAFARI_BUILD } from '../site-access';
import { runDiagnostics, type DiagnosticsPhase } from './checks';
import { appendProgress, clearProgress, previousRunReport, startProgress } from './progress';
import {
  backgroundContextFrom,
  backgroundKeyStoreSkip,
  formatLine,
  prefixed,
  skippedKeyStoreChecks,
  type CheckResult,
} from './report';

// The background runs its checks one after another, each with its own 5 s
// limit; these cover the worst case of every check timing out.
const WORKER_WAIT_MS: Record<DiagnosticsPhase, number> = { main: 120_000, keystore: 40_000 };

const report = document.getElementById('report') as HTMLPreElement;
const runButton = document.getElementById('run') as HTMLButtonElement;
const copyButton = document.getElementById('copy') as HTMLButtonElement;
const copied = document.getElementById('copied') as HTMLSpanElement;

function show(line: string): void {
  report.textContent += `${line}\n`;
}

/** Shows a line and saves it before returning, so a freeze after it can't lose it. */
async function print(line: string): Promise<void> {
  show(line);
  await appendProgress(browser.storage.local, line).catch(() => undefined);
}

/** Lets the browser paint before a step that might block the thread. */
function paint(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50));
}

async function runPage(phase: DiagnosticsPhase): Promise<void> {
  await runDiagnostics(phase, (result: CheckResult) => print(formatLine(prefixed('page', [result])[0] as CheckResult)));
}

/**
 * The background's results. It saves its own lines as they finish (checks.ts),
 * so they are only shown here, not saved again. Null if it didn't answer.
 */
async function runWorker(phase: DiagnosticsPhase): Promise<CheckResult[] | null> {
  const message: ExtensionMessage = { kind: 'DIAGNOSTICS_RUN', phase };
  let res: ExtensionResponse | undefined;
  try {
    res = await withTimeout(`worker ${phase}`, WORKER_WAIT_MS[phase], () =>
      browser.runtime.sendMessage(message) as Promise<ExtensionResponse | undefined>,
    );
  } catch (err) {
    await print(`worker: no answer — ${phase} checks (${err instanceof Error ? err.name : 'error'})`);
    return null;
  }
  if (res?.kind !== 'DIAGNOSTICS_RESULT') {
    await print(`worker: no answer — ${phase} checks (unexpected reply)`);
    return null;
  }
  for (const line of prefixed('worker', res.results)) show(formatLine(line));
  return res.results;
}

async function runWorkerKeyStore(workerMain: CheckResult[] | null): Promise<void> {
  const skip = backgroundKeyStoreSkip(backgroundContextFrom(workerMain ?? []), SAFARI_BUILD);
  if (skip) {
    for (const line of prefixed('worker', skippedKeyStoreChecks(skip))) await print(formatLine(line));
    return;
  }
  await print('started: worker key-store checks (CryptoKey in IndexedDB)');
  await paint();
  await runWorker('keystore');
}

async function showPreviousRun(): Promise<void> {
  const previous = await previousRunReport(browser.storage.local).catch(() => []);
  for (const line of previous) show(line);
}

async function runAll(): Promise<void> {
  document.title = 'Tokenomics self-test: running';
  runButton.disabled = true;
  const header = `Tokenomics self-test, ${new Date().toISOString()}`;
  show(header);
  await startProgress(browser.storage.local, header).catch(() => undefined);

  try {
    await runPage('main');
    const workerMain = await runWorker('main');
    await print('started: page key-store checks (CryptoKey in IndexedDB)');
    await paint();
    await runPage('keystore');
    await runWorkerKeyStore(workerMain);
    show('finished');
  } catch (err) {
    await print(`self-test stopped: ${err instanceof Error ? `${err.name}: ${err.message}` : 'unknown error'}`);
  } finally {
    // Reaching here means nothing froze and the whole report is on screen.
    await clearProgress(browser.storage.local).catch(() => undefined);
    runButton.disabled = false;
    document.title = 'Tokenomics self-test: done';
  }
}

runButton.addEventListener('click', () => {
  report.textContent = '';
  void runAll();
});
copyButton.addEventListener('click', () => {
  void navigator.clipboard.writeText(report.textContent ?? '').then(
    () => (copied.textContent = 'Copied.'),
    () => (copied.textContent = 'Couldn’t copy. Select the text and copy it instead.'),
  );
});

void showPreviousRun().then(runAll);
