import { useEffect, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type { ExtensionMessage, ExtensionResponse } from '../../messages';
import { TimeoutError, withTimeout } from '../../timeout';
import type { ApiKeyProviderId } from '../provider-copy';
import { SettingsSection } from './rows';

interface Props {
  provider: ApiKeyProviderId;
  /** Provider display name, for the field's accessible name. */
  name: string;
  hint: string;
}

type KeyStatus = { tone: 'ok' | 'error' | 'busy' | 'warning'; text: string } | null;

// How long the page waits for the background before saying so. Saving covers
// the key check (a network call) plus up to five 5 s storage steps, so it gets
// longer than the quick status and remove messages.
const KEY_STATUS_WAIT_MS = 15_000;
const KEY_SAVE_WAIT_MS = 40_000;

/**
 * Optional API key for a provider. The background worker verifies the key with
 * a real call before storing it, so a typo never replaces a working setup.
 * The stored key is never shown again — only "saved" is.
 */
export function ApiKeySection({ provider, name, hint }: Props) {
  // null: the worker didn't answer, so whether a key is saved is unknown.
  const [hasKey, setHasKey] = useState<boolean | null>(false);
  // A removed-key notice is up; Remove then dismisses it.
  const [notice, setNotice] = useState(false);
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState<KeyStatus>(null);

  // A background that never answers must not leave the page waiting forever.
  const send = (message: ExtensionMessage, waitMs: number): Promise<ExtensionResponse | undefined> =>
    withTimeout(message.kind, waitMs, () => browser.runtime.sendMessage(message) as Promise<ExtensionResponse | undefined>);

  useEffect(() => {
    void send({ kind: 'API_KEY_STATUS', provider }, KEY_STATUS_WAIT_MS)
      .catch(() => undefined)
      .then((res) => {
        if (res?.kind !== 'API_KEY_STATUS') {
          setHasKey(null);
          setStatus({ tone: 'error', text: 'Sorry, we couldn’t check the saved key. Reopen settings.' });
          return;
        }
        setHasKey(res.saved);
        if (res.saved) setStatus({ tone: 'ok', text: 'Connected with your API key.' });
        else if (res.removed) {
          setNotice(true);
          // Red tells the user a key is gone; amber only asks them to put it back.
          setStatus(
            res.removed !== 'safari-update'
              ? {
                  tone: 'error',
                  text: 'Sorry, your browser couldn’t store your API key securely, so we removed it to keep it safe. Please paste it again. If this keeps happening, try restarting your browser.',
                }
              : res.canStoreNow
                ? {
                    tone: 'warning',
                    text: 'Heads up: Safari is up to date now, so please add your key again. This time we’ll save and encrypt it for you.',
                  }
                : {
                    tone: 'error',
                    text: 'Heads up: to keep your API key safe, we removed it. This version of Safari can’t store it securely, but the newest one can. Update Safari in System Settings › General › Software Update, then paste your key again.',
                  },
          );
        }
      });
  }, [provider]);

  const handleSave = async () => {
    setStatus({ tone: 'busy', text: 'Checking key…' });
    try {
      const res = await send({ kind: 'API_KEY_SAVE', provider, key: draft }, KEY_SAVE_WAIT_MS);
      if (res?.kind === 'API_KEY_RESULT' && res.ok) {
        setHasKey(true);
        setNotice(false);
        setDraft('');
        setStatus({ tone: 'ok', text: 'Connected.' });
      } else if (res?.kind === 'API_KEY_RESULT') {
        setStatus({ tone: 'error', text: res.error });
      } else {
        setStatus({ tone: 'error', text: 'No response from the extension. Try again.' });
      }
    } catch (err) {
      // The background may still finish after we stop waiting, so don't claim
      // either outcome.
      setStatus(
        err instanceof TimeoutError
          ? { tone: 'error', text: 'Sorry, saving your key is taking too long. Reopen settings to see whether it was saved.' }
          : { tone: 'error', text: 'Could not reach the extension. Try again.' },
      );
    }
  };

  const handleRemove = async () => {
    try {
      const res = await send({ kind: 'API_KEY_REMOVE', provider }, KEY_STATUS_WAIT_MS);
      if (res?.kind !== 'ACK') {
        setStatus({ tone: 'error', text: 'No response from the extension. Try again.' });
        return;
      }
    } catch {
      setStatus({ tone: 'error', text: 'Could not reach the extension. Try again.' });
      return;
    }
    setHasKey(false);
    setNotice(false);
    setStatus({ tone: 'ok', text: 'Key removed. Tokenomics will use your signed-in session again.' });
  };

  return (
    <SettingsSection
      id={`section-${provider}-key`}
      label="API key (optional)"
      description={
        <>
          {hint} When a key is saved, Tokenomics uses it instead of your signed-in session and deletes any
          session token it saved earlier.
        </>
      }
    >
      <div class="key-panel">
        <div class="key-row">
          <input
            class="key-row__input"
            type="password"
            autocomplete="off"
            spellcheck={false}
            aria-label={`${name} API key`}
            placeholder={hasKey ? 'Paste a new key to replace' : 'Paste API key'}
            value={draft}
            onInput={(e) => setDraft((e.currentTarget as HTMLInputElement).value)}
          />
          <button
            type="button"
            class="key-row__button"
            disabled={draft.trim().length === 0 || status?.tone === 'busy'}
            onClick={() => void handleSave()}
          >
            Save
          </button>
          {hasKey !== false || notice ? (
            <button type="button" class="options-section__danger" onClick={() => void handleRemove()}>
              Remove
            </button>
          ) : null}
        </div>
        {/* Both regions stay in the page so screen readers hear every change;
            errors interrupt (alert), everything else waits its turn (status). */}
        <p class={`key-row__status key-row__status--${status?.tone ?? 'ok'}`} role="status">
          {status && status.tone !== 'error' ? status.text : ''}
        </p>
        <p class="key-row__status key-row__status--error" role="alert">
          {status?.tone === 'error' ? status.text : ''}
        </p>
      </div>
    </SettingsSection>
  );
}
