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
 * (progress.ts) and a stopped run is shown again on the next load. Key-store
 * checks that froze once are skipped until "Retry key storage check"
 * (key-store-attempt.ts).
 */

import browser from 'webextension-polyfill';
import type { ExtensionMessage, ExtensionResponse } from '../messages';
import { withTimeout } from '../timeout';
import { SAFARI_BUILD } from '../site-access';
import { runDiagnostics, type DiagnosticsPhase } from './checks';
import { nativeLog, newRunId, sendToNativeHandler, type NativeLog } from './native-log';
import { appendProgress, clearProgress, previousRunReport, startProgress } from './progress';
import { beginAttempt, clearAttempts, finishAttempt, PAGE_ATTEMPT_KEY } from './key-store-attempt';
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
const retryButton = document.getElementById('retry-key-store') as HTMLButtonElement;

function show(line: string): void {
  report.textContent += `${line}\n`;
}

// This run's channel to the Mac's unified log (Safari only; see native-log.ts).
let native: NativeLog = nativeLog(newRunId('page'), sendToNativeHandler);

/**
 * Shows a line and saves it before returning, so a freeze after it can't lose
 * it. Also sent to the native log; waited for only before a step that may
 * freeze (`beforeRiskyStep`), otherwise fire-and-forget.
 */
async function print(line: string, beforeRiskyStep = false): Promise<void> {
  show(line);
  await appendProgress(browser.storage.local, line).catch(() => undefined);
  const sent = native.line(line);
  if (beforeRiskyStep) await sent;
}

/** Lets the browser paint before a step that might block the thread. */
function paint(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50));
}

async function runPage(phase: DiagnosticsPhase): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  await runDiagnostics(phase, (result: CheckResult) => {
    results.push(result);
    return print(formatLine(prefixed('page', [result])[0] as CheckResult), phase === 'keystore');
  });
  return results;
}

/**
 * The page's CryptoKey checks, behind their own attempt marker
 * (key-store-attempt.ts): a page that froze here once skips them on reload
 * until "Retry key storage check" is pressed.
 */
async function runPageKeyStore(): Promise<void> {
  const area = browser.storage.local;
  const decision = await beginAttempt(area, PAGE_ATTEMPT_KEY, native.runId);
  if (!decision.run) {
    for (const line of prefixed('page', skippedKeyStoreChecks(decision.reason))) await print(formatLine(line));
    return;
  }
  // Anything that returns, even an error, finishes the attempt: only a freeze leaves it open.
  let ok = false;
  try {
    await print('started: page key-store checks (CryptoKey in IndexedDB)', true);
    await paint();
    ok = (await runPage('keystore')).every((r) => r.status === 'ok');
  } finally {
    await finishAttempt(area, PAGE_ATTEMPT_KEY, native.runId, ok);
  }
}

/**
 * The background's results. It saves and sends its own lines as they finish
 * (checks.ts), so they are only shown here. Null if it didn't answer.
 */
async function runWorker(phase: DiagnosticsPhase): Promise<CheckResult[] | null> {
  const message: ExtensionMessage = { kind: 'DIAGNOSTICS_RUN', phase, runId: native.runId };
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
  await print('started: worker key-store checks (CryptoKey in IndexedDB)', true);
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
  retryButton.disabled = true;
  native = nativeLog(newRunId('page'), sendToNativeHandler);
  const header = `Tokenomics self-test, ${new Date().toISOString()}, run ${native.runId}`;
  show(header);
  await startProgress(browser.storage.local, header).catch(() => undefined);
  void native.line(header);

  try {
    await runPage('main');
    const workerMain = await runWorker('main');
    await runPageKeyStore();
    await runWorkerKeyStore(workerMain);
    show('finished');
  } catch (err) {
    await print(`self-test stopped: ${err instanceof Error ? `${err.name}: ${err.message}` : 'unknown error'}`);
  } finally {
    // Reaching here means nothing froze and the whole report is on screen.
    await clearProgress(browser.storage.local).catch(() => undefined);
    void native.done();
    runButton.disabled = false;
    retryButton.disabled = false;
    document.title = 'Tokenomics self-test: done';
  }
}

runButton.addEventListener('click', () => {
  report.textContent = '';
  void runAll();
});
// Clears both attempt markers, so the CryptoKey checks run again, and starts a run.
retryButton.addEventListener('click', () => {
  report.textContent = '';
  void clearAttempts(browser.storage.local)
    .catch((err) => show(`could not clear the key storage markers: ${err instanceof Error ? err.message : 'unknown error'}`))
    .then(runAll);
});
copyButton.addEventListener('click', () => {
  void navigator.clipboard.writeText(report.textContent ?? '').then(
    () => (copied.textContent = 'Copied.'),
    () => (copied.textContent = 'Couldn’t copy. Select the text and copy it instead.'),
  );
});

void showPreviousRun().then(runAll);
