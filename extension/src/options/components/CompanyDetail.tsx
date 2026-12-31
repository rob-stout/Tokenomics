/**
 * A company's page (Group by company on): the tab's show/hide switch, then
 * its usage pools, each with its own switch and status. A pool's arrow opens
 * its own page, which holds what it needs and anything to set (ChatGPT's plan).
 */

import { PROVIDER_META, type ProviderId } from '../../types';
import { poolStatus, rowFix, type Company } from '../connections-layout';
import { rowStatusLine } from '../options-logic';
import type { DiagnosticsById } from '../use-diagnostics';
import { useSiteAccess } from '../use-site-access';
import { isShown, useProviderVisibility } from '../use-visibility';
import { IconChevronRight } from './icons';
import { RowFixButton } from './RowFixButton';
import { DetailView, SettingsSection, Switch, ToggleRow } from './rows';
import { SourceStatus } from './SourceStatus';

interface Props {
  company: Company;
  diagnostics: DiagnosticsById | null;
  onBack: () => void;
  /** Opens Settings, where Group by company is. */
  onOpenGrouping: () => void;
  /** Opens a pool's own page. */
  onOpenPool: (id: ProviderId) => void;
}

export function CompanyDetail({ company, diagnostics, onBack, onOpenGrouping, onOpenPool }: Props) {
  const { visibility, loaded, toggle } = useProviderVisibility();
  const { access, allow } = useSiteAccess();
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
          const name = PROVIDER_META[id].displayName;
          const fix = facts ? rowFix(facts, access(id)) : access(id) === 'missing' ? ({ kind: 'allow' } as const) : null;
          return (
            // Same shape as an AI Connections row: a click anywhere but the switch opens the page.
            <div
              key={id}
              class="toggle-row toggle-row--page"
              onClick={(e) => {
                if ((e.target as HTMLElement).closest('[role="switch"], .row-action')) return;
                onOpenPool(id);
              }}
            >
              <button
                type="button"
                class="provider-row__open"
                data-nav={`provider:${id}`}
                aria-label={`${name} settings`}
                aria-describedby={statusId}
              >
                <span class={`toggle-row__icon toggle-row__icon--${id}`} aria-hidden="true" />
                <span class="toggle-row__body">
                  <span class="toggle-row__label">{name}</span>
                  {facts ? <SourceStatus status={poolStatus(facts, rowStatusLine(facts, access(id)))} id={statusId} /> : null}
                </span>
              </button>
              {fix ? (
                <RowFixButton fix={fix} name={name} onAllow={() => allow(id)} />
              ) : (
                <Switch
                  checked={shown}
                  label={`${shown ? 'Hide' : 'Show'} ${name}`}
                  describedBy={statusId}
                  disabled={!loaded}
                  onChange={(next) => toggle(id, next)}
                />
              )}
              <span class="settings-row__trail" aria-hidden="true">
                <IconChevronRight />
              </span>
            </div>
          );
        })}
      </SettingsSection>
    </DetailView>
  );
}
