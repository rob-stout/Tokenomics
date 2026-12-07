/**
 * Self-test page (diagnostics/diagnostics.html), only in `--diagnostics`
 * builds. Runs the checks here and in the background and prints one plain
 * report, so nobody has to paste code into Safari's Web Inspector.
 *
 * Order matters: if the CryptoKey-in-IndexedDB step freezes a thread, every
 * line printed before it is already on screen, and a "started" line says
 * which step it was. So the "main" checks run first (page, then background),
 * then the key-store checks (background, then page).
 */

import browser from 'webextension-polyfill';
import type { ExtensionMessage, ExtensionResponse } from '../messages';
import { withTimeout } from '../timeout';
import { runDiagnostics, type DiagnosticsPhase } from './checks';
import { formatLine, prefixed, type CheckResult } from './report';

// The background runs its checks one after another, each with its own 5 s
// limit; these cover the worst case of every check timing out.
const WORKER_WAIT_MS: Record<DiagnosticsPhase, number> = { main: 120_000, keystore: 40_000 };

const report = document.getElementById('report') as HTMLPreElement;
const runButton = document.getElementById('run') as HTMLButtonElement;
const copyButton = document.getElementById('copy') as HTMLButtonElement;
const copied = document.getElementById('copied') as HTMLSpanElement;

function print(line: string): void {
  report.textContent += `${line}\n`;
}

/** Lets the browser paint before a step that might block the thread. */
function paint(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50));
}

async function runPage(phase: DiagnosticsPhase): Promise<void> {
  await runDiagnostics(phase, (result: CheckResult) => print(formatLine(prefixed('page', [result])[0] as CheckResult)));
}

async function runWorker(phase: DiagnosticsPhase): Promise<void> {
  const message: ExtensionMessage = { kind: 'DIAGNOSTICS_RUN', phase };
  let res: ExtensionResponse | undefined;
  try {
    res = await withTimeout(`worker ${phase}`, WORKER_WAIT_MS[phase], () =>
      browser.runtime.sendMessage(message) as Promise<ExtensionResponse | undefined>,
    );
  } catch (err) {
    print(`worker: no answer — ${phase} checks (${err instanceof Error ? err.name : 'error'})`);
    return;
  }
  if (res?.kind !== 'DIAGNOSTICS_RESULT') {
    print(`worker: no answer — ${phase} checks (unexpected reply)`);
    return;
  }
  for (const line of prefixed('worker', res.results)) print(formatLine(line));
}

async function runAll(): Promise<void> {
  document.title = 'Tokenomics self-test: running';
  runButton.disabled = true;
  report.textContent = `Tokenomics self-test, ${new Date().toISOString()}\n`;

  try {
    await runPage('main');
    await runWorker('main');
    print('started: worker key-store checks (CryptoKey in IndexedDB)');
    await paint();
    await runWorker('keystore');
    print('started: page key-store checks (CryptoKey in IndexedDB)');
    await paint();
    await runPage('keystore');
    print('finished');
  } catch (err) {
    print(`self-test stopped: ${err instanceof Error ? `${err.name}: ${err.message}` : 'unknown error'}`);
  } finally {
    runButton.disabled = false;
    document.title = 'Tokenomics self-test: done';
  }
}

runButton.addEventListener('click', () => void runAll());
copyButton.addEventListener('click', () => {
  void navigator.clipboard.writeText(report.textContent ?? '').then(
    () => (copied.textContent = 'Copied.'),
    () => (copied.textContent = 'Couldn’t copy. Select the text and copy it instead.'),
  );
});

void runAll();
