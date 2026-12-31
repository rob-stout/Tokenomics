import type { ConnectionRow, Host, Source } from './host';
import { Icon } from './icons';

const sourceIcon: Record<Source, 'extension' | 'pc'> = { extension: 'extension', pc: 'pc' };

/** Settings › AI Connections. */
export function Connections({ host, onBack }: { host: Host; onBack(): void }) {
  const { inTaskbar, more } = host.state.connections;
  return (
    <div class="page">
      <button class="back" onClick={onBack}><Icon name="back" size={12} />Settings</button>
      <h1>AI Connections</h1>
      <p class="intro">Drag to reorder. Turn a service on to add it to the taskbar.</p>
      <p class="key">
        <span><Icon name="extension" size={14} />Browser extension</span>
        <span><Icon name="pc" size={14} />On this PC</span>
      </p>
      {inTaskbar.length > 0 && <><h2>In your taskbar</h2><Card rows={inTaskbar} host={host} draggable /></>}
      {more.length > 0 && (
        <div class="more">
          <h2>More services</h2>
          {more.map(group => <section key={group.title}><h3>{group.title}</h3><Card rows={group.rows} host={host} /></section>)}
        </div>
      )}
      <p class="help">Need help connecting a provider? <button onClick={() => host.send({ type: 'openSetup' })}>Open the guided setup →</button></p>
    </div>
  );
}

function Card({ rows, host, draggable }: { rows: ConnectionRow[]; host: Host; draggable?: boolean }) {
  return <ul class="card">{rows.map(row => <Row key={row.id} row={row} host={host} draggable={draggable} />)}</ul>;
}

function Row({ row, host, draggable }: { row: ConnectionRow; host: Host; draggable?: boolean | undefined }) {
  const { fix } = row;
  return (
    <li class={`row ${row.on ? '' : 'off'} ${row.needsAttention ? 'attention' : ''}`}>
      {draggable && <span class="grip"><Icon name="reorder" size={14} /></span>}
      <span class="logo"><Icon name={row.icon} size={22} /></span>
      <span class="name">
        <b>{row.name}</b>
        <small>{row.sources.map(source => <Icon key={source} name={sourceIcon[source]} size={13} />)}<span>{row.status}</span></small>
      </span>
      {fix
        ? <button class="small" onClick={() => host.send(fix.command)}>{fix.label}</button>
        : <input type="checkbox" role="switch" checked={row.on} aria-label={`Show ${row.name}`}
            onChange={e => host.send({ type: 'setVisible', id: row.id, visible: e.currentTarget.checked })} />}
      <span class="arrow"><Icon name="forward" size={12} /></span>
    </li>
  );
}
