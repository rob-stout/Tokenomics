import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  buildDiagnosticsReport,
  formatDiagnosticsReport,
  githubIssueUrl,
  ISSUE_URL_LIMIT,
  type DiagnosticsReport,
} from '../../diagnostics-report';
import { IconExternal } from './icons';
import { DetailView } from './rows';

const IS_MAC = /Mac/i.test(navigator.platform);

/** Whole lines tall (CSS sizes the box from rows), so no line is cut in half. */
const REPORT_ROWS = 16;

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
  const [more, setMore] = useState(false);
  // Hidden providers are summarised in one line unless the person asks for them.
  const [includeHidden, setIncludeHidden] = useState(false);

  useEffect(() => {
    void buildDiagnosticsReport().then(setReport, () => setFailed(true));
  }, []);

  useEffect(() => {
    if (copy !== 'copied') return;
    const id = setTimeout(() => setCopy('idle'), 4000);
    return () => clearTimeout(id);
  }, [copy]);

  const text = report ? formatDiagnosticsReport(report, { includeHidden }) : '';

  const handleCopy = async () => {
    setCopy((await copyText(text, field.current)) ? 'copied' : 'failed');
  };

  // Fade the box's bottom edge while there's more report below, so it reads as scrollable.
  const updateMore = () => {
    const el = field.current;
    setMore(!!el && el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  };
  useLayoutEffect(updateMore, [text]);

  return (
    <DetailView title="Report a problem" onBack={onBack}>
      <p class="detail__lede">
        Nothing is sent automatically. This report contains no usage numbers, tokens or account details — check it
        before you share it.
      </p>

      {/* Always in the page, so the failure is announced when it happens. */}
      <p class="key-row__status key-row__status--error" role="alert">
        {failed ? 'Sorry, the report couldn’t be made. Reopen settings and try again.' : ''}
      </p>

      {failed ? null : (
        <>
          <label class="checkbox">
            <input
              type="checkbox"
              checked={includeHidden}
              onChange={(e) => setIncludeHidden((e.currentTarget as HTMLInputElement).checked)}
            />
            Include hidden providers
          </label>
          <div class={`report__box${more ? ' report__box--more' : ''}`}>
            <textarea
              ref={field}
              class="report__text"
              readOnly
              spellcheck={false}
              aria-label="Problem report"
              rows={REPORT_ROWS}
              value={report ? text : 'Preparing the report…'}
              onScroll={updateMore}
            />
          </div>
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
              <a class="button" href={githubIssueUrl(report, text, ISSUE_URL_LIMIT, { includeHidden })} target="_blank" rel="noreferrer noopener">
                Open GitHub issue
                <IconExternal />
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
            The issue opens with this report in its link, so github.com receives it as soon as the page opens, and
            issues are public. Add what you were doing when it went wrong. You’ll need a GitHub account.
          </p>
        </>
      )}
    </DetailView>
  );
}
