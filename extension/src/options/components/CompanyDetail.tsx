/**
 * A company's page (Group by company on): the tab's show/hide switch, then
 * its usage pools, each with its own switch, status and what it needs.
 */

import { macRequirement } from '../../requirements';
import { PROVIDER_META } from '../../types';
import { needsMacApp, poolStatus, type Company } from '../connections-layout';
import { rowStatusLine } from '../options-logic';
import type { DiagnosticsById } from '../use-diagnostics';
import { useSiteAccess } from '../use-site-access';
import { isShown, useProviderVisibility } from '../use-visibility';
import { RequirementBlock } from './RequirementBlock';
import { DetailView, SettingsSection, Switch, ToggleRow } from './rows';
import { SourceStatus } from './SourceStatus';

interface Props {
  company: Company;
  diagnostics: DiagnosticsById | null;
  onBack: () => void;
  /** Opens Settings, where Group by company is. */
  onOpenGrouping: () => void;
}

export function CompanyDetail({ company, diagnostics, onBack, onOpenGrouping }: Props) {
  const { visibility, loaded, toggle } = useProviderVisibility();
  const { access } = useSiteAccess();
  const anyShown = company.pools.some((id) => isShown(visibility, id));
  const setAll = (next: boolean) => {
    for (const id of company.pools) if (isShown(visibility, id) !== next) toggle(id, next);
  };

  return (
    <DetailView
      title={company.title}
      backLabel="AI Connections"
      icon={<span class={`detail__icon toggle-row__icon toggle-row__icon--${company.icon}`} aria-hidden="true" />}
      onBack={onBack}
    >
      <SettingsSection id="section-visibility" label="Visibility">
        <ToggleRow
          label="Show in popup"
          helper={`One ${company.title.split(' ')[0]} tab with both below.`}
          checked={anyShown}
          disabled={!loaded}
          switchLabel={`Show ${company.title}`}
          onChange={setAll}
        />
      </SettingsSection>

      <SettingsSection
        id="section-pools"
        label="Usage pools"
        footer={
          <p class="settings-section__note">
            Shown in one tab because{' '}
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault();
                onOpenGrouping();
              }}
            >
              Group by company
            </a>{' '}
            is on.
          </p>
        }
      >
        {company.pools.map((id) => {
          const facts = diagnostics?.[id];
          const statusId = `pool-status-${id}`;
          const shown = isShown(visibility, id);
          const need = facts && needsMacApp(facts) ? macRequirement(id) : null;
          return (
            <div key={id} class="pool-row">
              <div class="toggle-row pool-row__main">
                <span class={`toggle-row__icon toggle-row__icon--${id}`} aria-hidden="true" />
                <span class="toggle-row__body">
                  <span class="toggle-row__label">{PROVIDER_META[id].displayName}</span>
                  {facts ? <SourceStatus status={poolStatus(facts, rowStatusLine(facts, access(id)))} id={statusId} /> : null}
                </span>
                <Switch
                  checked={shown}
                  label={`${shown ? 'Hide' : 'Show'} ${PROVIDER_META[id].displayName}`}
                  describedBy={statusId}
                  disabled={!loaded}
                  onChange={(next) => toggle(id, next)}
                />
              </div>
              {need ? <RequirementBlock requirement={need} compact /> : null}
            </div>
          );
        })}
      </SettingsSection>
    </DetailView>
  );
}
