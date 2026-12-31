// Opens any screen in a browser with made-up numbers (the Mac's demo data):
// demo.html?screen=home&theme=dark&size=large&color=full
// `behind` is the desktop colour showing through the panel.
import { render } from 'preact';
import { screens } from './demo-data';
import type { AppState, Command, Host } from './host';
import { Panel, type Page } from './panel';

const query = new URLSearchParams(location.search);
const screen = query.get('screen') ?? 'home';
const theme = query.get('theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
if (theme === 'dark') document.documentElement.dataset.theme = 'dark';
document.documentElement.style.background = query.get('behind') ?? '';

const state: AppState = {
  ...screens[screen]!(),
  textSize: (query.get('size') ?? 'compact') as AppState['textSize'],
  color: (query.get('color') ?? 'transparent') as AppState['color'],
};
const listeners: (() => void)[] = [];
const host: Host = {
  state,
  onChange: listener => { listeners.push(listener); },
  send(command: Command) {
    if (command.type === 'selectBrand') state.selected = command.brand;
    if (command.type === 'refresh') state.refreshes++;
    if (command.type === 'setTextSize') state.textSize = command.size;
    if (command.type === 'setColor') state.color = command.color;
    if (command.type === 'setGroupByCompany') state.settings.groupByCompany = command.on;
    if (command.type === 'setStartWithWindows') state.settings.startWithWindows = command.on;
    if (command.type === 'setVisible') {
      const rows = [...state.connections.inTaskbar, ...state.connections.more.flatMap(g => g.rows)];
      for (const row of rows) if (row.id === command.id) row.on = command.visible;
    }
    listeners.forEach(listener => listener());
  },
};
const page = (['settings', 'text-size', 'color', 'connections'] as Page[]).find(p => screen.startsWith(p)) ?? 'home';
render(<Panel host={host} page={page} />, document.body);
