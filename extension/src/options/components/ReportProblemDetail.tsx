import { useEffect, useRef, useState } from 'preact/hooks';
import {
  buildDiagnosticsReport,
  formatDiagnosticsReport,
  githubIssueUrl,
  type DiagnosticsReport,
} from '../../diagnostics-report';
import { DetailView } from './rows';

const IS_MAC = /Mac/i.test(navigator.platform);

type CopyState = 'idle' | 'copied' | 'failed';

/**
 * Copies without the clipboard permission: the async Clipboard API is allowed
 * from a click on a focused extension page. If the browser refuses anyway,
 * the selected-text copy command is the fallback (also allowed from a click).
 */
async function copyText(text: string, field: HTMLTextAreaElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (!field) return false;
    field.focus();
    field.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }
}

/**
 * Builds a plain-text report the user can read, copy, or take to a GitHub
 * issue. Nothing leaves the browser unless they do one of those.
 */
export function ReportProblemDetail({ onBack }: { onBack: () => void }) {
  const [report, setReport] = useState<DiagnosticsReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [copy, setCopy] = useState<CopyState>('idle');
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void buildDiagnosticsReport().then(setReport, () => setFailed(true));
  }, []);

  useEffect(() => {
    if (copy !== 'copied') return;
    const id = setTimeout(() => setCopy('idle'), 4000);
    return () => clearTimeout(id);
  }, [copy]);

  const text = report ? formatDiagnosticsReport(report) : '';

  const handleCopy = async () => {
    setCopy((await copyText(text, field.current)) ? 'copied' : 'failed');
  };

  return (
    <DetailView title="Report a problem" onBack={onBack}>
      <p class="detail__lede">
        Nothing is sent automatically. This report contains no usage numbers, tokens or account details — check it
        before you share it.
      </p>

      {failed ? (
        <p class="key-row__status key-row__status--error" role="status">
          Sorry, the report couldn’t be made. Reopen settings and try again.
        </p>
      ) : (
        <>
          <textarea
            ref={field}
            class="report__text"
            readOnly
            spellcheck={false}
            aria-label="Problem report"
            rows={Math.min(18, Math.max(8, text.split('\n').length))}
            value={report ? text : 'Preparing the report…'}
          />
          <div class="report__actions">
            <button
              type="button"
              class="button button--primary"
              disabled={!report}
              onClick={() => void handleCopy()}
            >
              Copy report
            </button>
            {report ? (
              <a class="button" href={githubIssueUrl(report, text)} target="_blank" rel="noreferrer noopener">
                Open GitHub issue
                <span class="visually-hidden"> (opens in a new tab)</span>
              </a>
            ) : null}
            <span
              class={`report__copy-status${copy === 'failed' ? ' report__copy-status--error' : ''}`}
              role="status"
            >
              {copy === 'copied'
                ? 'Copied.'
                : copy === 'failed'
                  ? `Couldn’t copy. The report is selected, so press ${IS_MAC ? '⌘C' : 'Ctrl+C'}.`
                  : ''}
            </span>
          </div>
          <p class="settings-section__note">
            The GitHub issue opens with this report filled in. Add what you were doing when it went wrong. You’ll need
            a GitHub account.
          </p>
        </>
      )}
    </DetailView>
  );
}
