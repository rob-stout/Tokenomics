// Everything that crosses between the page and the Windows app. The app works out all numbers
// and wording (tested in C#); the page only draws them. Secrets never appear here.

export type ServiceIcon =
  | 'claude' | 'codex' | 'gemini' | 'copilot' | 'cursor' | 'stability' | 'midjourney' | 'leonardo'
  | 'runway' | 'elevenlabs' | 'suno' | 'udio' | 'grok' | 'perplexity';

/** One usage bar. `pace` is how far through the window we are, 0 to 1; 0 or 1 hides the dot. */
export interface Bar { label: string; percent: number; pace: number; note: string }

export interface Notice {
  icon: 'warning' | 'link' | 'extension' | 'chart';
  title?: string;
  text: string;
  action?: { label: string; command: Command };
  link?: { label: string; command: Command };
}

export interface Pool {
  id: string;
  name: string;
  plan?: string;
  body:
    | { kind: 'usage'; bars: Bar[]; credits?: string; notes?: string[]; extraUsage?: { value: string; percent: number }; balance?: string }
    | { kind: 'notice'; notice: Notice }
    | { kind: 'loading' };
}

export interface Brand { id: string; name: string; icon: ServiceIcon; pools: Pool[] }

export type Source = 'extension' | 'pc';

/** A row in AI Connections. A service that can't be read yet has a `fix` instead of its switch. */
export interface ConnectionRow {
  id: string;
  name: string;
  icon: ServiceIcon;
  status: string;
  sources: Source[];
  needsAttention?: boolean;
  on: boolean;
  fix?: { label: string; command: Command };
}

export interface AppState {
  textSize: 'compact' | 'medium' | 'large';
  /** Settings › Color. Also decides the taskbar rings, which the app draws. */
  color: 'transparent' | 'full';
  settings: { connected: string; notifications: string; groupByCompany: boolean; startWithWindows: boolean };
  brands: Brand[];
  selected: string;
  synced: string;
  /** Goes up by one with every refresh, which replays the bars and spins the arrow. */
  refreshes: number;
  smartRings: boolean;
  connections: { inTaskbar: ConnectionRow[]; more: { title: string; rows: ConnectionRow[] }[] };
}

export type Command =
  | { type: 'refresh' } | { type: 'share' } | { type: 'chooseRings' } | { type: 'openNotifications' } | { type: 'openHowItWorks' } | { type: 'openAbout' }
  | { type: 'openFeedback' } | { type: 'openReset' } | { type: 'exit' } | { type: 'openSetup'; service?: string }
  | { type: 'getExtension' } | { type: 'openGuide'; service: string }
  | { type: 'selectBrand'; brand: string } | { type: 'setVisible'; id: string; visible: boolean }
  | { type: 'setTextSize'; size: AppState['textSize'] } | { type: 'setColor'; color: AppState['color'] }
  | { type: 'setGroupByCompany'; on: boolean } | { type: 'setStartWithWindows'; on: boolean };

export interface Host {
  state: AppState;
  onChange(listener: () => void): void;
  send(command: Command): void;
}
