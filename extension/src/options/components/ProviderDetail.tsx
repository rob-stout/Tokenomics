/**
 * A provider's page, opened from its AI Connections row: where it's read and
 * its status, what it needs when that's missing (the Mac app, Cursor), the
 * show/hide switch, and anything to set (ElevenLabs and Leonardo's API key,
 * ChatGPT's plan).
 */

import { macRequirement } from '../../requirements';
import { needsMacApp, poolStatus, rowFix } from '../connections-layout';
import { rowStatusLine } from '../options-logic';
import { RequirementBlock } from './RequirementBlock';
import { RowFixButton } from './RowFixButton';
import { siteFor } from '../../popup/popup-logic';
import type { Requirement } from '../../requirements';
import { SourceStatus } from './SourceStatus';
import { API_KEY_HINTS, isApiKeyProvider, PROVIDER_ABOUT } from '../provider-copy';
import { PROVIDER_META, type ProviderId } from '../../types';
import type { DiagnosticsById } from '../use-diagnostics';
import { useSiteAccess } from '../use-site-access';
import { isShown, useProviderVisibility } from '../use-visibility';
import { ApiKeySection } from './ApiKeySection';
import { ChatGPTPlanSection } from './ChatGPTPlanSection';
import { DetailView, SettingsSection, ToggleRow } from './rows';

interface Props {
  id: ProviderId;
  diagnostics: DiagnosticsById | null;
  /** The page Back returns to, when not AI Connections. */
  backLabel?: string;
  onBack: () => void;
}

export function ProviderDetail({ id, diagnostics, backLabel = 'AI Connections', onBack }: Props) {
  const meta = PROVIDER_META[id];
  const { visibility, loaded, toggle } = useProviderVisibility();
  const { access, allow } = useSiteAccess();
  const facts = diagnostics?.[id];
  const shown = isShown(visibility, id);
  const fix = facts ? rowFix(facts, access(id)) : access(id) === 'missing' ? ({ kind: 'allow' } as const) : null;
  const site = siteFor(id)?.site ?? meta.displayName;
  // What's missing, with its fix. While something is, there's no Show switch: it can't show anything yet.
  const need: Requirement | null =
    facts && needsMacApp(facts)
      ? macRequirement(id)
      : fix?.kind === 'link'
        ? { phrase: 'Not signed in', why: `Sign in to ${site} in this browser and Tokenomics reads it from there.`, links: [{ label: fix.label, href: fix.href }] }
        : null;

  return (
    <DetailView
      title={meta.displayName}
      backLabel={backLabel}
      icon={<span class={`detail__icon toggle-row__icon toggle-row__icon--${id}`} aria-hidden="true" />}
      subtitle={PROVIDER_ABOUT[id]}
      meta={
        facts ? (
          <p class="detail__status">
            <SourceStatus status={poolStatus(facts, rowStatusLine(facts, access(id)))} />
          </p>
        ) : null
      }
      onBack={onBack}
    >
      {need ? (
        <section class="settings-section" aria-label="What it needs">
          <div class="settings-card settings-card--padded">
            <RequirementBlock requirement={need} />
          </div>
        </section>
      ) : fix?.kind === 'allow' ? (
        <section class="settings-section" aria-label="What it needs">
          <div class="settings-card settings-card--padded">
            <div class="requirement-block">
              <p class="requirement-block__phrase">Needs access to {site}</p>
              <p class="requirement-block__why">Safari asks before an extension can read a site. Allow it once and Tokenomics reads it from there.</p>
              <div class="requirement-block__links">
                <RowFixButton fix={fix} name={meta.displayName} onAllow={() => allow(id)} />
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {fix ? null : (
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
      )}

      {isApiKeyProvider(id) ? (
        <ApiKeySection provider={id} name={meta.displayName} hint={API_KEY_HINTS[id]} />
      ) : null}

      {id === 'chatgpt' ? <ChatGPTPlanSection /> : null}
    </DetailView>
  );
}
