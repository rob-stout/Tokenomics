import type { AppState, Bar, Brand, ConnectionRow, Notice, Pool, ServiceIcon, Source } from './host';

const bar = (label: string, percent: number, pace: number, note: string): Bar => ({ label, percent, pace, note });
const pool = (id: string, name: string, plan: string, ...bars: Bar[]): Pool => ({ id, name, plan, body: { kind: 'usage', bars } });
const brand = (id: string, name: string, icon: ServiceIcon, ...pools: Pool[]): Brand => ({ id, name, icon, pools });

const brands = (): Brand[] => [
  brand('anthropic', 'Claude', 'claude', pool('claude', 'Claude', 'Pro',
    bar('5-Hour Window', 42, 0.36, 'Resets in 3h 12m'), bar('7-Day Window', 18, 0.29, 'Resets Sunday'))),
  brand('openai', 'ChatGPT', 'codex',
    pool('chatgpt', 'ChatGPT', 'Plus', bar('3-Hour Window', 60, 0.17, '~60% estimated'), bar('Weekly Thinking', 28, 0.43, '~28% estimated')),
    pool('codex', 'Codex CLI', 'Plus', bar('5-Hour Window', 30, 0.18, 'Resets in 4h 6m'), bar('Weekly', 12, 0.25, 'Resets Sunday'))),
  brand('google', 'Gemini', 'gemini',
    pool('geminiConsumer', 'Gemini (app)', 'Free', bar('5-Hour Window', 88, 0.84, 'Resets in 48m'), bar('Weekly', 12, 0.14, 'Resets Jan 6')),
    pool('gemini', 'Gemini CLI', 'Free', bar('Tokens Today', 55, 0.67, 'Resets in 8h 0m'), bar('Requests Today', 40, 0.67, 'Resets in 8h 0m'))),
  brand('copilot', 'Copilot', 'copilot', pool('copilot', 'GitHub Copilot', 'Individual', bar('Premium Requests', 40, 0.4, 'Resets Jan 18'))),
  brand('cursor', 'Cursor', 'cursor', pool('cursor', 'Cursor', 'Pro', bar('Monthly Requests', 25, 0.27, 'Resets Jan 22'))),
  brand('stability', 'Stability AI', 'stability', pool('stableDiffusion', 'Stability AI', 'Core', bar('Credits', 0, 0, '25 credits remaining'))),
  brand('midjourney', 'Midjourney', 'midjourney', pool('midjourney', 'Midjourney', 'Standard', bar('Fast Hours', 70, 0.73, '4.2 / 6.0 hrs used'))),
  brand('elevenlabs', 'ElevenLabs', 'elevenlabs', pool('elevenlabs', 'ElevenLabs', 'Creator', bar('Characters', 95, 0.61, '95,000 / 100,000 used'))),
];

const row = (id: string, name: string, icon: ServiceIcon, status: string, ...sources: Source[]): ConnectionRow =>
  ({ id, name, icon, status, sources, on: true });
const off = (r: ConnectionRow): ConnectionRow => ({ ...r, on: false });
const needsExtension = (id: string, name: string, icon: ServiceIcon): ConnectionRow =>
  ({ ...off(row(id, name, icon, 'Needs the browser extension', 'extension')), fix: { label: 'Get the extension →', command: { type: 'getExtension' } } });

const base = (): AppState => ({
  textSize: 'compact', color: 'transparent', brands: brands(), selected: 'anthropic', synced: 'Updated just now', refreshes: 0, smartRings: true,
  settings: { connected: '8 connected', notifications: '80% — All providers', groupByCompany: true, startWithWindows: false },
  connections: {
    inTaskbar: [
      row('anthropic', 'Claude', 'claude', 'Connected · Pro', 'pc'),
      row('openai', 'ChatGPT & Codex', 'codex', '2 connected · Plus', 'extension', 'pc'),
      row('google', 'Gemini', 'gemini', '2 connected · Free', 'extension', 'pc'),
      row('copilot', 'GitHub Copilot', 'copilot', 'Connected · Individual', 'pc'),
      row('cursor', 'Cursor', 'cursor', 'Connected · Pro', 'pc'),
      row('stability', 'Stability AI', 'stability', 'Connected · Core', 'pc'),
      row('midjourney', 'Midjourney', 'midjourney', 'Connected · Standard', 'extension'),
      row('elevenlabs', 'ElevenLabs', 'elevenlabs', 'Connected · Creator', 'extension'),
    ],
    more: [],
  },
});

const notice = (n: Notice) => (): AppState => {
  const state = base();
  state.brands[0]!.pools = [{ id: 'claude', name: 'Claude', body: { kind: 'notice', notice: n } }];
  return state;
};

export const screens: Record<string, () => AppState> = {
  home: base,
  'home-two-pools': () => ({ ...base(), selected: 'openai' }),
  'home-three-services': () => ({ ...base(), brands: brands().slice(0, 3) }),
  'home-one-service': () => ({ ...base(), brands: brands().slice(0, 1) }),
  'home-last-tab': () => ({ ...base(), selected: 'elevenlabs' }),
  'home-everything': () => {
    const state = base();
    state.brands[0]!.pools = [{
      id: 'claude', name: 'Claude', plan: 'Max',
      body: {
        kind: 'usage',
        bars: [bar('5-Hour Window', 100, 0.9, 'Resets in 28m'), bar('7-Day Window', 64, 0.5, 'Resets Sunday'), bar('Fable Weekly', 31, 0.5, 'Resets Sunday')],
        credits: '$2.15 of $40.00',
        extraUsage: { value: '$12.34 / $50.00', percent: 25 },
        notes: ['Last read 20m ago'],
        balance: '$5.39',
      },
    }];
    return state;
  },
  'home-loading': () => {
    const state = base();
    state.brands[0]!.pools = [{ id: 'claude', name: 'Claude', body: { kind: 'loading' } }];
    return state;
  },
  'home-expired': notice({
    icon: 'warning', title: 'Anthropic authentication expired',
    text: 'Walk through reconnecting. Tokenomics will detect it automatically.',
    action: { label: 'Reconnect', command: { type: 'openSetup', service: 'claude' } },
  }),
  'home-not-set-up': notice({
    icon: 'link', title: "Anthropic isn't set up yet", text: 'Set it up below. You can change it anytime in Settings → AI Connections.',
    action: { label: 'Set Up Claude', command: { type: 'openSetup', service: 'claude' } },
    link: { label: 'View setup guide →', command: { type: 'openGuide', service: 'claude' } },
  }),
  'home-needs-extension': notice({
    icon: 'extension', title: 'Needs the browser extension', text: "ChatGPT usage is read in your browser, where you're signed in.",
    action: { label: 'Get the extension →', command: { type: 'getExtension' } },
  }),
  settings: base,
  'text-size': base,
  color: base,
  connections: base,
  'connections-mixed': () => {
    const state = base();
    const [claude, openai, , copilot, cursor] = state.connections.inTaskbar;
    state.connections = {
      inTaskbar: [claude!, { ...openai!, status: 'ChatGPT needs the browser extension', sources: ['extension'], needsAttention: true }, cursor!],
      more: [
        { title: 'Platforms', rows: [off(row('google', 'Gemini', 'gemini', 'Off', 'extension', 'pc'))] },
        { title: 'Coding tools', rows: [{ ...off(copilot!), status: 'Not signed in', fix: { label: 'Sign In', command: { type: 'openSetup', service: 'copilot' } } }] },
        { title: 'Image & video', rows: [needsExtension('midjourney', 'Midjourney', 'midjourney'), needsExtension('leonardo', 'Leonardo', 'leonardo'),
          { ...off(row('runway', 'Runway', 'runway', 'Not installed', 'pc')), fix: { label: 'Connect', command: { type: 'openSetup', service: 'runway' } } }] },
      ],
    };
    return state;
  },
};
