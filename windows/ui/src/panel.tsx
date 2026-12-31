import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Connections } from './connections';
import type { AppState, Bar, Brand, Host, Notice, Pool } from './host';
import { Icon } from './icons';
import { Choice, colors, Settings, textSizes } from './settings';

export type Page = 'home' | 'settings' | 'connections' | 'text-size' | 'color';

/** The panel that opens from the taskbar icon. */
export function Panel({ host, page = 'home' }: { host: Host; page?: Page }) {
  const [, redraw] = useState(0);
  const [current, setCurrent] = useState<Page>(page);
  const toSettings = () => setCurrent('settings');
  useEffect(() => host.onChange(() => redraw(n => n + 1)), [host]);
  const { state } = host;
  useLayoutEffect(() => { document.documentElement.dataset.color = state.color; }, [state.color]);
  return (
    <main class={`panel ${state.textSize} ${state.brands.length >= 4 ? 'wide' : ''}`}>
      {current === 'home' && <Home host={host} state={state} onSettings={toSettings} />}
      {current === 'settings' && <Settings host={host} open={setCurrent} />}
      {current === 'connections' && <Connections host={host} onBack={toSettings} />}
      {current === 'text-size' && (
        <Choice title="Text Size" note="The panel resizes to fit." value={state.textSize} options={textSizes} onBack={toSettings}
          onChoose={size => host.send({ type: 'setTextSize', size })} />
      )}
      {current === 'color' && (
        <Choice title="Color" note="Full Color uses the Tokenomics palette for the panel and the taskbar rings." value={state.color} options={colors}
          onBack={toSettings} onChoose={color => host.send({ type: 'setColor', color })} />
      )}
    </main>
  );
}

function Home({ host, state, onSettings }: { host: Host; state: AppState; onSettings(): void }) {
  const brand = state.brands.find(b => b.id === state.selected) ?? state.brands[0];
  const several = (brand?.pools.length ?? 0) > 1;
  return (
    <>
      <header>
        <h1>Tokenomics</h1>
        {brand && !several && <Plan pool={brand.pools[0]} />}
        <button class="quiet" aria-label="Share Tokenomics" onClick={() => host.send({ type: 'share' })}><Icon name="share" size={16} /></button>
      </header>
      {state.brands.length > 1
        ? <Tabs brands={state.brands} selected={brand?.id} onSelect={id => host.send({ type: 'selectBrand', brand: id })} />
        : <hr />}
      {brand && (
        <div key={brand.id} id="usage" role={state.brands.length > 1 ? 'tabpanel' : undefined} aria-label={brand.name} class="pools">
          {brand.pools.map(pool => (
            <section key={pool.id}>
              {several && <div class="pool-heading"><h2>{pool.name}</h2><Plan pool={pool} /></div>}
              <PoolBody pool={pool} host={host} replay={state.refreshes} />
            </section>
          ))}
        </div>
      )}
      <footer>
        <span class="synced">{state.synced}</span>
        <button class="quiet" aria-label="Refresh" onClick={() => host.send({ type: 'refresh' })}>
          <span key={state.refreshes} class={state.refreshes > 0 ? 'spin' : ''}><Icon name="refresh" size={16} /></span>
        </button>
        <i class="rule" />
        <button class="quiet" aria-label="Choose what the taskbar rings show" onClick={() => host.send({ type: 'chooseRings' })}>
          <Icon name={state.smartRings ? 'rings' : 'pin'} size={16} /><Icon name="down" size={10} />
        </button>
        <i class="rule" />
        <button class="quiet" aria-label="Settings" onClick={onSettings}><Icon name="settings" size={16} /></button>
      </footer>
    </>
  );
}

const Plan = ({ pool }: { pool: Pool | undefined }) => (pool?.plan ? <span class="plan">{pool.plan}</span> : null);

/** One tab per company: names up to three, then icons with only the selected one named. */
function Tabs({ brands, selected, onSelect }: { brands: Brand[]; selected: string | undefined; onSelect(id: string): void }) {
  const strip = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState({ left: false, right: false });
  const iconsOnly = brands.length >= 4;

  const measure = () => {
    const el = strip.current;
    if (el) setHidden({ left: el.scrollLeft > 1, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
  };
  useEffect(() => {
    strip.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
    measure();
  }, [selected, brands.length]);

  const onKey = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const next = step && brands[brands.findIndex(b => b.id === selected) + step];
    if (!next) return;
    event.preventDefault();
    onSelect(next.id);
    strip.current?.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus();
  };

  return (
    <div class="tabs">
      <div ref={strip} role="tablist" aria-label="AI services" onScroll={measure} onKeyDown={onKey}
        class={`strip ${iconsOnly ? 'icons-only' : ''} ${hidden.left ? 'more-left' : ''} ${hidden.right ? 'more-right' : ''}`}>
        {brands.map(brand => {
          const on = brand.id === selected;
          return (
            <button key={brand.id} data-id={brand.id} role="tab" aria-selected={on} aria-controls="usage" tabIndex={on ? 0 : -1}
              aria-label={brand.name} title={iconsOnly && !on ? brand.name : undefined} onClick={() => onSelect(brand.id)}>
              <Icon name={brand.icon} size={14} />{(!iconsOnly || on) && <span>{brand.name}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PoolBody({ pool, host, replay }: { pool: Pool; host: Host; replay: number }) {
  const { body } = pool;
  if (body.kind === 'loading') return <div class="notice"><i class="spinner" /><p>Loading usage data...</p></div>;
  if (body.kind === 'notice') return <NoticeView notice={body.notice} host={host} />;
  return (
    <div class="usage">
      {body.bars.map(bar => <UsageBar key={bar.label} bar={bar} replay={replay} />)}
      {body.credits && <Amount label="Usage credits" value={body.credits} />}
      {body.notes?.map(note => <p key={note} class="note">{note}</p>)}
      {body.extraUsage && (
        <div class={`amount extra ${body.extraUsage.percent >= 100 ? 'over' : ''}`}>
          <span>Extra Usage</span><small>{body.extraUsage.value}</small>
          <div class="track"><div class="fill" style={{ width: `${Math.min(body.extraUsage.percent, 100)}%` }} /></div>
        </div>
      )}
      {body.balance && <Amount label="Credits Balance" value={body.balance} />}
    </div>
  );
}

const Amount = ({ label, value }: { label: string; value: string }) => <div class="amount"><span>{label}</span><b>{value}</b></div>;

/** `replay` rebuilds the bar, which fills it from empty again. */
function UsageBar({ bar, replay }: { bar: Bar; replay: number }) {
  const percent = Math.trunc(bar.percent);
  return (
    <div class="bar" role="group" aria-label={`${bar.label}: ${percent} percent, ${bar.note}`}>
      <div class="bar-top"><span>{bar.label}</span><strong>{percent}%</strong></div>
      <div key={replay} class="track">
        <div class="fill" style={{ width: `${Math.min(Math.max(bar.percent, 0), 100)}%` }} />
        {bar.pace > 0.01 && bar.pace < 0.99 && <i class="pace" style={{ left: `${bar.pace * 100}%` }} />}
      </div>
      <p class="note">{bar.note}</p>
    </div>
  );
}

function NoticeView({ notice, host }: { notice: Notice; host: Host }) {
  const { action, link } = notice;
  return (
    <div class={`notice ${notice.icon}`}>
      <Icon name={notice.icon} size={20} />
      {notice.title && <h3>{notice.title}</h3>}
      <p>{notice.text}</p>
      {action && <button class="primary" onClick={() => host.send(action.command)}>{action.label}</button>}
      {link && <button class="text-link" onClick={() => host.send(link.command)}>{link.label}</button>}
    </div>
  );
}
