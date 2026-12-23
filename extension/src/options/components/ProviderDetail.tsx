/**
 * A provider's page, opened from its AI Connections row: where it's read and
 * its status, what it needs when that's missing (the Mac app, Cursor), the
 * show/hide switch, and anything to set (ElevenLabs and Leonardo's API key,
 * ChatGPT's plan).
 */

import { macRequirement } from '../../requirements';
import { needsMacApp, poolStatus } from '../connections-layout';
import { rowStatusLine } from '../options-logic';
import { RequirementBlock } from './RequirementBlock';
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
  onBack: () => void;
}

export function ProviderDetail({ id, diagnostics, onBack }: Props) {
  const meta = PROVIDER_META[id];
  const { visibility, loaded, toggle } = useProviderVisibility();
  const { access } = useSiteAccess();
  const facts = diagnostics?.[id];
  const shown = isShown(visibility, id);
  const need = facts && needsMacApp(facts) ? macRequirement(id) : null;

  return (
    <DetailView
      title={meta.displayName}
      backLabel="AI Connections"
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
      ) : null}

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

      {isApiKeyProvider(id) ? (
        <ApiKeySection provider={id} name={meta.displayName} hint={API_KEY_HINTS[id]} />
      ) : null}

      {id === 'chatgpt' ? <ChatGPTPlanSection /> : null}
    </DetailView>
  );
}
