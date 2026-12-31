// Opens any screen in a browser with made-up numbers (the Mac's demo data):
// demo.html?screen=home&theme=dark&size=large
import { render } from 'preact';
import { screens } from './demo-data';
import type { AppState, Command, Host } from './host';
import { Panel } from './panel';

const query = new URLSearchParams(location.search);
const screen = query.get('screen') ?? 'home';
const theme = query.get('theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
if (theme === 'dark') document.documentElement.dataset.theme = 'dark';

const state: AppState = { ...screens[screen]!(), textSize: (query.get('size') ?? 'compact') as AppState['textSize'] };
const listeners: (() => void)[] = [];
const host: Host = {
  state,
  onChange: listener => { listeners.push(listener); },
  send(command: Command) {
    if (command.type === 'selectBrand') state.selected = command.brand;
    if (command.type === 'refresh') state.refreshes++;
    if (command.type === 'setVisible') {
      const rows = [...state.connections.inTaskbar, ...state.connections.more.flatMap(g => g.rows)];
      for (const row of rows) if (row.id === command.id) row.on = command.visible;
    }
    listeners.forEach(listener => listener());
  },
};
render(<Panel host={host} page={screen.startsWith('connections') ? 'connections' : 'home'} />, document.body);
