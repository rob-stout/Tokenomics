/**
 * One provider's settings: show/hide, its API key or plan where it has one,
 * Safari site access, and when it was last read.
 */

import { useEffect, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import { buildDiagnosticsReport, type ProviderDiagnostics } from '../../diagnostics-report';
import { hostOf, joinHosts, missingOrigins, PROVIDER_ORIGINS, SAFARI_BUILD } from '../../site-access';
import { PROVIDER_META, type ProviderId } from '../../types';
import { providerStatusLine } from '../options-logic';
import { API_KEY_HINTS, isApiKeyProvider, PROVIDER_ABOUT } from '../provider-copy';
import { isShown, useProviderVisibility } from '../use-visibility';
import { ApiKeySection } from './ApiKeySection';
import { ChatGPTPlanSection } from './ChatGPTPlanSection';
import { DetailView, InfoRow, SettingsSection, ToggleRow } from './rows';

interface Props {
  id: ProviderId;
  onBack: () => void;
}

export function ProviderDetail({ id, onBack }: Props) {
  const meta = PROVIDER_META[id];
  const { visibility, loaded, toggle } = useProviderVisibility();
  const status = useProviderStatus(id);
  const shown = isShown(visibility, id);

  return (
    <DetailView
      title={meta.displayName}
      icon={<span class={`detail__icon toggle-row__icon toggle-row__icon--${id}`} aria-hidden="true" />}
      subtitle={PROVIDER_ABOUT[id]}
      meta={status ? <p class="detail__status">{providerStatusLine(status)}</p> : null}
      onBack={onBack}
    >
      <SettingsSection id="section-visibility" label="Visibility">
        <ToggleRow
          label={`Show ${meta.displayName}`}
          helper="Turn off to hide it from the popup (and the Mac app, when connected)."
          checked={shown}
          disabled={!loaded}
          switchLabel={`Show ${meta.displayName}`}
          onChange={(next) => toggle(id, next)}
        />
      </SettingsSection>

      {SAFARI_BUILD && PROVIDER_ORIGINS[id] ? <SiteAccessSection id={id} /> : null}

      {isApiKeyProvider(id) ? (
        <ApiKeySection provider={id} name={meta.displayName} hint={API_KEY_HINTS[id]} />
      ) : null}

      {id === 'chatgpt' ? <ChatGPTPlanSection /> : null}
    </DetailView>
  );
}

/** The provider's line from the problem report, kept fresh while the page is open. */
function useProviderStatus(id: ProviderId): ProviderDiagnostics | null {
  const [status, setStatus] = useState<ProviderDiagnostics | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void buildDiagnosticsReport()
        .then((report) => {
          if (alive) setStatus(report.providers.find((p) => p.id === id) ?? null);
        })
        .catch(() => undefined);
    load();
    const handler = (_changes: unknown, area: string) => {
      if (area === 'local') load();
    };
    browser.storage.onChanged.addListener(handler);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(handler);
    };
  }, [id]);
  return status;
}

// ── Safari site access ───────────────────────────────────────────

/**
 * Safari grants sites one at a time; the popup asks from its empty state, and
 * this is the same ask (and the same words) from settings.
 */
function SiteAccessSection({ id }: { id: ProviderId }) {
  const name = PROVIDER_META[id].displayName;
  const hosts = (PROVIDER_ORIGINS[id] ?? []).map(hostOf);
  // null while the first check runs.
  const [missing, setMissing] = useState<string[] | null>(null);
  // We asked, and Safari still says no (the user denied it before).
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    const load = () => void missingOrigins(id, browser.permissions).then(setMissing);
    load();
    // Also covers grants made in Safari's own prompt or settings while the page is open.
    browser.permissions.onAdded.addListener(load);
    browser.permissions.onRemoved.addListener(load);
    return () => {
      browser.permissions.onAdded.removeListener(load);
      browser.permissions.onRemoved.removeListener(load);
    };
  }, [id]);

  // Called straight from the click: Safari only shows its prompt during a user
  // gesture, so nothing may be awaited before `request`.
  const handleAllow = () => {
    if (!missing || missing.length === 0) return;
    void browser.permissions
      .request({ origins: missing })
      .catch(() => false)
      .then(async () => {
        // Re-check instead of trusting the answer: Safari resolves `true` without
        // asking for a site the user already set to Deny.
        const stillMissing = await missingOrigins(id, browser.permissions);
        setMissing(stillMissing);
        setBlocked(stillMissing.length > 0);
      });
  };

  const needsAccess = missing !== null && missing.length > 0;
  const missingHosts = (missing ?? []).map(hostOf);

  return (
    <SettingsSection
      id="section-site-access"
      label="Site access"
      footer={
        needsAccess ? (
          blocked ? (
            <p class="settings-section__note">
              Safari is blocking Tokenomics on {joinHosts(missingHosts)}. To fix it, open Safari › Settings ›
              Websites, choose Tokenomics, and set {missingHosts.length > 1 ? 'them' : 'it'} to Allow.
            </p>
          ) : (
            <p class="settings-section__note">
              Safari needs your OK before Tokenomics can read your {name} usage.
            </p>
          )
        ) : null
      }
    >
      <InfoRow
        label="Websites"
        helper={joinHosts(hosts)}
        value={
          missing === null ? null : needsAccess ? (
            blocked ? (
              <span class="status-text status-text--warning">Blocked</span>
            ) : (
              <button type="button" class="key-row__button" onClick={handleAllow}>
                Allow in Safari
              </button>
            )
          ) : (
            <span class="status-text status-text--ok">Allowed</span>
          )
        }
      />
    </SettingsSection>
  );
}
