import type { ComponentChildren } from 'preact';
import type { AppState, Command, Host } from './host';
import { Icon } from './icons';
import type { Page } from './panel';

export const textSizes: Record<AppState['textSize'], string> = { compact: 'Compact', medium: 'Medium', large: 'Large' };
export const colors: Record<AppState['color'], string> = { transparent: 'Transparent', full: 'Full Color' };

type IconName = Parameters<typeof Icon>[0]['name'];

/** The gear. Rows with their own page open it here; the rest ask the app. */
export function Settings({ host, open }: { host: Host; open(page: Page): void }) {
  const { state } = host;
  const { settings } = state;
  const ask = (command: Command) => () => host.send(command);
  return (
    <div class="page settings">
      <Back label="Back" onBack={() => open('home')} />
      <h1>Settings</h1>
      <Group title="Providers">
        <Row icon="services" label="AI Connections" detail={settings.connected} onClick={() => open('connections')} />
        <Row icon="add" label="Setup providers…" onClick={ask({ type: 'openSetup' })} />
      </Group>
      <Group title="Preferences">
        <Row icon="bell" label="Notifications" detail={settings.notifications} onClick={ask({ type: 'openNotifications' })} />
        <Row icon="textSize" label="Text Size" detail={textSizes[state.textSize]} onClick={() => open('text-size')} />
        <Row icon="color" label="Color" detail={colors[state.color]} onClick={() => open('color')} />
        <Toggle icon="company" label="Group by Company" on={settings.groupByCompany} onChange={on => host.send({ type: 'setGroupByCompany', on })} />
        <Toggle icon="startup" label="Start with Windows" on={settings.startWithWindows} onChange={on => host.send({ type: 'setStartWithWindows', on })} />
      </Group>
      <Group title="Learn">
        <Row icon="info" label="How It Works" onClick={ask({ type: 'openHowItWorks' })} />
        <Row icon="star" label="About Tokenomics" onClick={ask({ type: 'openAbout' })} />
      </Group>
      <Group title="Extras">
        <Row icon="bug" label="Report Bugs / Feedback" plain onClick={ask({ type: 'openFeedback' })} />
        <Row icon="reset" label="Reset Tokenomics…" plain onClick={ask({ type: 'openReset' })} />
        <Row icon="exit" label="Exit Tokenomics" plain onClick={ask({ type: 'exit' })} />
      </Group>
    </div>
  );
}

/** Pick one of a few. Choosing applies at once, so the page shows the result. */
export function Choice<T extends string>({ title, note, value, options, onBack, onChoose }: {
  title: string; note: string; value: T; options: Record<T, string>; onBack(): void; onChoose(value: T): void;
}) {
  return (
    <div class="page settings">
      <Back label="Settings" onBack={onBack} />
      <h1>{title}</h1>
      <ul class="options">
        {(Object.keys(options) as T[]).map(key => (
          <li key={key}>
            <button class="setting" aria-pressed={key === value} onClick={() => onChoose(key)}>
              <span>{options[key]}</span>{key === value && <i class="tick"><Icon name="tick" size={16} /></i>}
            </button>
          </li>
        ))}
      </ul>
      <p class="note">{note}</p>
    </div>
  );
}

const Back = ({ label, onBack }: { label: string; onBack(): void }) => <button class="back" onClick={onBack}><Icon name="back" size={12} />{label}</button>;

const Group = ({ title, children }: { title: string; children: ComponentChildren }) => <><h2>{title}</h2><ul>{children}</ul></>;

function Row({ icon, label, detail, plain, onClick }: { icon: IconName; label: string; detail?: string; plain?: boolean; onClick(): void }) {
  return (
    <li>
      <button class="setting" onClick={onClick}>
        <Icon name={icon} size={16} /><span>{label}</span>{detail && <small>{detail}</small>}{!plain && <Icon name="forward" size={12} />}
      </button>
    </li>
  );
}

function Toggle({ icon, label, on, onChange }: { icon: IconName; label: string; on: boolean; onChange(on: boolean): void }) {
  return (
    <li>
      <label class="setting">
        <Icon name={icon} size={16} /><span>{label}</span>
        <input type="checkbox" role="switch" checked={on} onChange={event => onChange(event.currentTarget.checked)} />
      </label>
    </li>
  );
}
