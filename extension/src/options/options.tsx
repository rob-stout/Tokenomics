import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type { ExtensionMessage, ExtensionResponse } from '../messages';
import type { ChatGPTPlan } from '../chatgpt';
import type { ProviderOrderSetting, ProviderVisibilitySetting } from '../bridge-types';
import {
  getChatGPTPlanAuto,
  getChatGPTPlanOverride,
  getGroupByCompany,
  getShowSiteNames,
  setGroupByCompany,
  grantConsent,
  hasConsent,
  revokeConsentAndClear,
  setShowSiteNames,
} from '../storage';
import { useTextLabels } from '../label-mode';
import { TEXT_LABELS_ONLY } from '../labels';
import { ConsentScreen } from '../popup/components/ConsentScreen';
import { PROVIDER_META, type ProviderId } from '../types';
import { dropIndex, effectiveOrder, groupByBrand, moveInOrder } from '../provider-order';
import { TRYTOKENOMICS_URL } from '../urls';
import { applyOrderChange, applyVisibilityToggle } from './options-logic';
import { TimeoutError, withTimeout } from '../timeout';

// ── Theme ────────────────────────────────────────────

function applyTheme() {
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
}

// ── Types ────────────────────────────────────────────

/**
 * The value stored/sent. 'auto' means "clear the override".
 * Must match the CHATGPT_SET_PLAN message union — 'unknown' is intentionally
 * excluded because users cannot meaningfully choose it.
 */
type PlanChoice = 'auto' | 'free' | 'go' | 'plus' | 'prolite' | 'pro' | 'promax' | 'team';

const OVERRIDE_PLANS: readonly string[] = ['free', 'go', 'plus', 'prolite', 'pro', 'promax', 'team'];

interface RadioOption {
  value: PlanChoice;
  label: string;
  helper: string;
}

// ── Storage helpers ──────────────────────────────────

async function loadVisibility(): Promise<Record<string, ProviderVisibilitySetting>> {
  const result = await browser.storage.local.get('providerVisibility');
  const raw = result['providerVisibility'];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, ProviderVisibilitySetting>;
  }
  return {};
}

async function saveVisibility(map: Record<string, ProviderVisibilitySetting>): Promise<void> {
  await browser.storage.local.set({ providerVisibility: map });
}

async function loadOrder(): Promise<ProviderOrderSetting | undefined> {
  const result = await browser.storage.local.get('providerOrder');
  const raw = result['providerOrder'];
  return raw && typeof raw === 'object' && Array.isArray((raw as ProviderOrderSetting).order)
    ? (raw as ProviderOrderSetting)
    : undefined;
}

async function saveOrder(setting: ProviderOrderSetting): Promise<void> {
  await browser.storage.local.set({ providerOrder: setting });
}

// ── Visibility storage setter (browser-polyfill-aware) ────────────

const browserSaveVisibility = saveVisibility;

// ── Helpers ──────────────────────────────────────────

function planDisplayName(plan: ChatGPTPlan): string {
  switch (plan) {
    case 'free': return 'Free';
    case 'go': return 'Go';
    case 'plus': return 'Plus';
    case 'prolite': return 'Pro 100';
    case 'pro': return 'Pro 200';
    case 'promax': return 'Pro 500';
    case 'team': return 'Team';
    case 'business': return 'Business';
    case 'enterprise': return 'Enterprise';
    case 'edu': return 'Edu';
    case 'unknown': return 'Unknown';
  }
}

function buildOptions(autoPlan: ChatGPTPlan): RadioOption[] {
  const autoLabel =
    autoPlan !== 'unknown'
      ? `Auto-detect (currently: ${planDisplayName(autoPlan)})`
      : 'Auto-detect (plan not yet detected)';

  return [
    {
      value: 'auto',
      label: autoLabel,
      helper: 'Tokenomics reads your plan from the ChatGPT session automatically.',
    },
    {
      value: 'free',
      label: 'Free',
      helper: 'Unlimited everyday chat, so no message estimate is shown.',
    },
    {
      value: 'go',
      label: 'Go',
      helper: 'Unlimited everyday chat, so no message estimate is shown.',
    },
    {
      value: 'plus',
      label: 'Plus',
      helper: '160 messages / 3-hour window · 3,000 Thinking messages / week.',
    },
    {
      value: 'prolite',
      label: 'Pro 100',
      helper: 'Effectively uncapped on GPT-5.x · 15,000 Thinking messages / week.',
    },
    {
      value: 'pro',
      label: 'Pro 200',
      helper: 'Effectively uncapped on GPT-5.x · 15,000 Thinking messages / week.',
    },
    {
      value: 'promax',
      label: 'Pro 500',
      helper: 'Effectively uncapped on GPT-5.x · 15,000 Thinking messages / week.',
    },
    {
      value: 'team',
      label: 'Team',
      helper: '160 messages / 3-hour window · 3,000 Thinking messages / week.',
    },
  ];
}

// ── ProviderVisibilitySection ─────────────────────────

const IS_MAC = /Mac/i.test(navigator.platform);

/** What each row tracks. Same-brand pairs (Codex CLI/ChatGPT, Gemini CLI/Gemini app) are separate limits. */
const PROVIDER_ABOUT: Record<ProviderId, string> = {
  claude: 'Chats and Claude Code share these limits',
  codex: 'OpenAI’s coding agent, in Terminal',
  chatgpt: 'Chats on chatgpt.com, separate from Codex CLI',
  gemini: 'Google’s coding agent, in Terminal',
  geminiConsumer: 'Chats on gemini.google.com, separate from Gemini CLI',
  copilot: 'Coding assistant in your editor',
  cursor: 'AI code editor',
  midjourney: 'Image generation (Fast hours)',
  elevenlabs: 'Voice generation credits',
  grok: 'Chats on grok.com (daily queries)',
  perplexity: 'Pro searches and research',
  leonardo: 'Image generation credits',
  suno: 'Music generation credits',
  udio: 'Music generation credits',
};

function ProviderVisibilitySection() {
  const [visibility, setVisibility] = useState<Record<string, ProviderVisibilitySetting>>({});
  const [orderSetting, setOrderSetting] = useState<ProviderOrderSetting | undefined>(undefined);
  const [dragId, setDragId] = useState<ProviderId | null>(null);
  // Live order while dragging, so the other rows slide out of the way under the pointer.
  const [preview, setPreview] = useState<ProviderId[] | null>(null);
  const [pointerY, setPointerY] = useState(0);
  const grabOffset = useRef(0);
  const groupRef = useRef<HTMLDivElement>(null);
  const lastTops = useRef(new Map<string, number>());
  const savedOrder = effectiveOrder(orderSetting?.order);
  const order = preview ?? savedOrder;

  useEffect(() => {
    void loadVisibility().then(setVisibility);
    void loadOrder().then(setOrderSetting);
  }, []);

  // Live storage updates (Mac app may sync visibility while the page is open).
  useEffect(() => {
    const handler = (
      changes: Record<string, browser.Storage.StorageChange>,
      area: string,
    ) => {
      if (area !== 'local') return;
      if ('providerVisibility' in changes) {
        const next = changes['providerVisibility']?.newValue as
          | Record<string, ProviderVisibilitySetting>
          | undefined;
        if (next) setVisibility(next);
      }
      // The Mac app may reorder while this page is open.
      if ('providerOrder' in changes) {
        setOrderSetting(changes['providerOrder']?.newValue as ProviderOrderSetting | undefined);
      }
    };
    browser.storage.onChanged.addListener(handler);
    return () => browser.storage.onChanged.removeListener(handler);
  }, []);

  const handleToggle = (id: ProviderId, enabled: boolean) => {
    // Optimistic update first, then async persist + bridge send.
    const optimistic: Record<string, ProviderVisibilitySetting> = {
      ...visibility,
      [id]: { enabled, lastChangedAt: new Date().toISOString() },
    };
    setVisibility(optimistic);

    void applyVisibilityToggle(id, enabled, visibility, browserSaveVisibility).then(setVisibility);
  };

  const commitOrder = (moved: ProviderId[], movedId: ProviderId) => {
    // Same-brand rows travel together so the Mac's single brand tab matches.
    const next = groupByBrand(moved, movedId);
    // Optimistic so the row moves immediately; the stamped setting replaces it.
    setOrderSetting({ order: next, lastChangedAt: orderSetting?.lastChangedAt ?? '' });
    void applyOrderChange(next, orderSetting, saveOrder).then(setOrderSetting);
  };

  const rows = () =>
    Array.from(groupRef.current?.querySelectorAll<HTMLElement>('[data-provider]') ?? []);

  const startDrag = (e: PointerEvent, id: ProviderId) => {
    // The switch keeps its click; everything else on the row picks the row up.
    if (e.button !== 0 || (e.target as HTMLElement).closest('[role="switch"]')) return;
    const row = e.currentTarget as HTMLElement;
    row.setPointerCapture(e.pointerId);
    grabOffset.current = e.clientY - row.getBoundingClientRect().top;
    setPointerY(e.clientY);
    setDragId(id);
    setPreview([...savedOrder]);
  };

  const moveDrag = (e: PointerEvent) => {
    if (!dragId || !preview || !groupRef.current) return;
    setPointerY(e.clientY);
    // Same midpoint rule as the popup tabs and the Mac popover: a row only moves once
    // the pointer passes its middle, so it can't flip back and forth under the cursor.
    const top = groupRef.current.getBoundingClientRect().top;
    const mids = rows()
      .filter((r) => r.dataset.provider !== dragId)
      .map((r) => top + r.offsetTop + r.offsetHeight / 2);
    const to = dropIndex(mids, e.clientY);
    if (preview.indexOf(dragId) === to) return;
    const next = preview.filter((p) => p !== dragId);
    next.splice(to, 0, dragId);
    setPreview(next);
  };

  const endDrag = () => {
    if (!dragId) return;
    const final = preview;
    const moved = dragId;
    setDragId(null);
    setPreview(null);
    if (final && final.join() !== savedOrder.join()) commitOrder(final, moved);
  };

  // The dragged row follows the pointer; the rest slide (FLIP) into their new slots.
  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const top = group.getBoundingClientRect().top;
    for (const row of rows()) {
      const id = row.dataset.provider ?? '';
      const prev = lastTops.current.get(id);
      lastTops.current.set(id, row.offsetTop);
      if (id === dragId) {
        row.style.transition = 'none';
        row.style.transform = `translateY(${pointerY - grabOffset.current - (top + row.offsetTop)}px)`;
      } else if (prev !== undefined && prev !== row.offsetTop) {
        row.style.transition = 'none';
        row.style.transform = `translateY(${prev - row.offsetTop}px)`;
        void row.offsetHeight; // commit the start position before animating
        row.style.transition = '';
        row.style.transform = '';
      } else if (!dragId) {
        row.style.transform = '';
        row.style.transition = '';
      }
    }
  });

  return (
    <section class="options-section">
      <div class="options-section__header">
        <span class="options-section__icon options-section__icon--providers" aria-hidden="true" />
        <h2 class="options-section__title">Providers</h2>
      </div>
      <p class="options-section__description">
        Turn a provider off to hide it from the menu bar and popup. Drag to set the tab order. In the toolbar
        popup, {IS_MAC ? '⌘' : 'Ctrl'}-drag a tab ({IS_MAC ? 'Ctrl' : '⌘'}-drag on{' '}
        {IS_MAC ? 'Windows' : 'Mac'}). Both sync automatically when the Mac app is connected;
        providers only one side has are skipped.
      </p>

      <div class="toggle-group" ref={groupRef}>
        {order.map((id, index) => {
          const meta = PROVIDER_META[id];
          const entry = visibility[id];
          // Default to enabled when no entry exists.
          const isEnabled = entry ? entry.enabled : true;

          return (
            // A div, not a label: a label would forward body clicks to the first button inside it.
            <div
              key={id}
              data-provider={id}
              class={`toggle-row toggle-row--sortable${dragId === id ? ' toggle-row--dragging' : ''}`}
              onPointerDown={(e) => startDrag(e, id)}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              <button
                type="button"
                class="order-handle"
                aria-label={`Reorder ${meta.displayName}. Use the up and down arrow keys.`}
                onKeyDown={(e) => {
                  const delta = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
                  if (!delta || (delta < 0 && index === 0) || (delta > 0 && index === order.length - 1)) return;
                  e.preventDefault();
                  commitOrder(moveInOrder(order, id, delta), id);
                }}
              >
                ⠿
              </button>
              <span class={`toggle-row__icon toggle-row__icon--${id}`} aria-hidden="true" />
              <span class="toggle-row__body">
                <span class="toggle-row__label">{meta.displayName}</span>
                <span class="toggle-row__helper">{PROVIDER_ABOUT[id]}</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={isEnabled}
                class={`toggle-switch${isEnabled ? ' toggle-switch--on' : ''}`}
                aria-label={`${isEnabled ? 'Hide' : 'Show'} ${meta.displayName}`}
                onClick={() => handleToggle(id, !isEnabled)}
              >
                <span class="toggle-switch__thumb" />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ── ApiKeySection ─────────────────────────────────────

interface ApiKeySectionProps {
  provider: 'elevenlabs' | 'leonardo';
  title: string;
  hint: string;
}

type KeyStatus = { tone: 'ok' | 'error' | 'busy' | 'warning'; text: string } | null;

// How long the page waits for the background before saying so. Saving covers
// the key check (a network call) plus up to five 5 s storage steps, so it gets
// longer than the quick status and remove messages.
const KEY_STATUS_WAIT_MS = 15_000;
const KEY_SAVE_WAIT_MS = 40_000;

/**
 * Optional API key for a provider. The background worker verifies the key with
 * a real call before storing it, so a typo never replaces a working setup.
 * The stored key is never shown again — only "saved" is.
 */
function ApiKeySection({ provider, title, hint }: ApiKeySectionProps) {
  // null: the worker didn't answer, so whether a key is saved is unknown.
  const [hasKey, setHasKey] = useState<boolean | null>(false);
  // A removed-key notice is up; Remove then dismisses it.
  const [notice, setNotice] = useState(false);
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState<KeyStatus>(null);

  // A background that never answers must not leave the page waiting forever.
  const send = (message: ExtensionMessage, waitMs: number): Promise<ExtensionResponse | undefined> =>
    withTimeout(message.kind, waitMs, () => browser.runtime.sendMessage(message) as Promise<ExtensionResponse | undefined>);

  useEffect(() => {
    void send({ kind: 'API_KEY_STATUS', provider }, KEY_STATUS_WAIT_MS)
      .catch(() => undefined)
      .then((res) => {
        if (res?.kind !== 'API_KEY_STATUS') {
          setHasKey(null);
          setStatus({ tone: 'error', text: 'Sorry, we couldn’t check the saved key. Reopen settings.' });
          return;
        }
        setHasKey(res.saved);
        if (res.saved) setStatus({ tone: 'ok', text: 'Connected with your API key.' });
        else if (res.removed) {
          setNotice(true);
          // Red tells the user a key is gone; amber only asks them to put it back.
          setStatus(
            res.removed !== 'safari-update'
              ? {
                  tone: 'error',
                  text: 'Sorry, your browser couldn’t store your API key securely, so we removed it to keep it safe. Please paste it again. If this keeps happening, try restarting your browser.',
                }
              : res.canStoreNow
                ? {
                    tone: 'warning',
                    text: 'Heads up: Safari is up to date now, so please add your key again. This time we’ll save and encrypt it for you.',
                  }
                : {
                    tone: 'error',
                    text: 'Heads up: to keep your API key safe, we removed it. This version of Safari can’t store it securely, but the newest one can. Update Safari in System Settings › General › Software Update, then paste your key again.',
                  },
          );
        }
      });
  }, [provider]);

  const handleSave = async () => {
    setStatus({ tone: 'busy', text: 'Checking key…' });
    try {
      const res = await send({ kind: 'API_KEY_SAVE', provider, key: draft }, KEY_SAVE_WAIT_MS);
      if (res?.kind === 'API_KEY_RESULT' && res.ok) {
        setHasKey(true);
        setNotice(false);
        setDraft('');
        setStatus({ tone: 'ok', text: 'Connected.' });
      } else if (res?.kind === 'API_KEY_RESULT') {
        setStatus({ tone: 'error', text: res.error });
      } else {
        setStatus({ tone: 'error', text: 'No response from the extension. Try again.' });
      }
    } catch (err) {
      // The background may still finish after we stop waiting, so don't claim
      // either outcome.
      setStatus(
        err instanceof TimeoutError
          ? { tone: 'error', text: 'Sorry, saving your key is taking too long. Reopen settings to see whether it was saved.' }
          : { tone: 'error', text: 'Could not reach the extension. Try again.' },
      );
    }
  };

  const handleRemove = async () => {
    try {
      const res = await send({ kind: 'API_KEY_REMOVE', provider }, KEY_STATUS_WAIT_MS);
      if (res?.kind !== 'ACK') {
        setStatus({ tone: 'error', text: 'No response from the extension. Try again.' });
        return;
      }
    } catch {
      setStatus({ tone: 'error', text: 'Could not reach the extension. Try again.' });
      return;
    }
    setHasKey(false);
    setNotice(false);
    setStatus({ tone: 'ok', text: 'Key removed. Tokenomics will use your signed-in session again.' });
  };

  return (
    <section class="options-section">
      <div class="options-section__header">
        <span class={`options-section__icon options-section__icon--${provider}`} aria-hidden="true" />
        <h2 class="options-section__title">{title}</h2>
      </div>
      <p class="options-section__description">
        API key (optional). {hint} When a key is saved, Tokenomics uses it instead
        of your signed-in session and deletes any session token it saved earlier.
      </p>
      <div class="key-row">
        <input
          class="key-row__input"
          type="password"
          autocomplete="off"
          spellcheck={false}
          aria-label={`${title} API key`}
          placeholder={hasKey ? 'Key saved — paste a new one to replace it' : 'Paste API key'}
          value={draft}
          onInput={(e) => setDraft((e.currentTarget as HTMLInputElement).value)}
        />
        <button
          type="button"
          class="key-row__button"
          disabled={draft.trim().length === 0 || status?.tone === 'busy'}
          onClick={() => void handleSave()}
        >
          Save
        </button>
        {hasKey !== false || notice ? (
          <button type="button" class="options-section__danger" onClick={() => void handleRemove()}>
            Remove
          </button>
        ) : null}
      </div>
      {status ? (
        <p class={`key-row__status key-row__status--${status.tone}`} role="status">
          {status.text}
        </p>
      ) : null}
    </section>
  );
}

// ── LabelModeSection ──────────────────────────────────

/** "Show site names instead of logos" — hidden in logo-free (--text-labels) builds. */
function LabelModeSection() {
  const effective = useTextLabels();
  const [stored, setStored] = useState<boolean | null>(null);

  useEffect(() => {
    void getShowSiteNames().then(setStored);
  }, []);

  if (TEXT_LABELS_ONLY) return null;

  const isOn = stored ?? effective;
  const handleToggle = () => {
    setStored(!isOn);
    void setShowSiteNames(!isOn);
  };

  return (
    <section class="options-section">
      <div class="options-section__header">
        <h2 class="options-section__title">Appearance</h2>
      </div>
      <div class="toggle-group">
        <label class="toggle-row">
          <span class="toggle-row__body">
            <span class="toggle-row__label">Show site names instead of logos</span>
            <span class="toggle-row__helper">
              Popup tabs show plain text names; no logos are displayed
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={isOn}
            class={`toggle-switch${isOn ? ' toggle-switch--on' : ''}`}
            aria-label="Show site names instead of logos"
            onClick={handleToggle}
          >
            <span class="toggle-switch__thumb" />
          </button>
        </label>
      </div>
    </section>
  );
}

// ── GroupByCompanySection ─────────────────────────────

/** "Group by company": ChatGPT + Codex CLI and Gemini + Gemini CLI share one tab. */
function GroupByCompanySection() {
  const [isOn, setIsOn] = useState<boolean>(true);

  useEffect(() => {
    void getGroupByCompany().then(setIsOn);
  }, []);

  const handleToggle = () => {
    setIsOn(!isOn);
    void setGroupByCompany(!isOn);
  };

  return (
    <section class="options-section">
      <div class="options-section__header">
        <h2 class="options-section__title">Tabs</h2>
      </div>
      <div class="toggle-group">
        <label class="toggle-row">
          <span class="toggle-row__body">
            <span class="toggle-row__label">Group by company</span>
            <span class="toggle-row__helper">
              One tab per company: ChatGPT and Codex CLI together, Gemini and Gemini CLI together
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={isOn}
            class={`toggle-switch${isOn ? ' toggle-switch--on' : ''}`}
            aria-label="Group by company"
            onClick={handleToggle}
          >
            <span class="toggle-switch__thumb" />
          </button>
        </label>
      </div>
    </section>
  );
}

// ── Component ────────────────────────────────────────

function Options({ onStop }: { onStop: () => void }) {
  useTextLabels(); // applies <html data-labels> so CSS hides logos in text mode
  const [autoPlan, setAutoPlan] = useState<ChatGPTPlan>('unknown');
  // null means no override is set (radio shows 'auto').
  // 'unknown' is never a valid override value so we narrow to PlanChoice.
  const [override, setOverride] = useState<Exclude<PlanChoice, 'auto'> | null>(null);

  // Load initial values from storage.
  useEffect(() => {
    void Promise.all([getChatGPTPlanAuto(), getChatGPTPlanOverride()]).then(
      ([auto, ov]) => {
        setAutoPlan(auto);
        // getChatGPTPlanOverride already filters 'unknown' to null, but the
        // return type is ChatGPTPlan | null. Cast to our narrower type.
        const validOverride =
          ov !== null && OVERRIDE_PLANS.includes(ov) ? (ov as Exclude<PlanChoice, 'auto'>) : null;
        setOverride(validOverride);
      },
    );
  }, []);

  // Keep the auto-detect label fresh if the SW re-detects while the page is open.
  useEffect(() => {
    const handler = (
      changes: Record<string, browser.Storage.StorageChange>,
      area: string,
    ) => {
      if (area !== 'local') return;
      if ('chatgptPlanAuto' in changes) {
        const next = changes['chatgptPlanAuto']?.newValue as ChatGPTPlan | undefined;
        if (next) setAutoPlan(next);
      }
    };
    browser.storage.onChanged.addListener(handler);
    return () => browser.storage.onChanged.removeListener(handler);
  }, []);

  // Derive which radio is currently selected.
  const selected: PlanChoice = override ?? 'auto';

  const handleChange = (choice: PlanChoice) => {
    // Don't optimistically update local state — let storage.onChanged
    // round-trip confirm it. But for snappy feel we can update immediately.
    setOverride(choice === 'auto' ? null : choice);

    const message: ExtensionMessage = {
      kind: 'CHATGPT_SET_PLAN',
      plan: choice,
    };
    void browser.runtime.sendMessage(message).catch((err: unknown) => {
      console.warn('[tokenomics:options] SET_PLAN failed', err);
    });
  };

  const options = buildOptions(autoPlan);

  return (
    <div class="options-page">
      <header class="options-page__header">
        <div class="options-page__wordmark">
          <span class="options-page__wordmark-text">Tokenomics</span>
        </div>
        <h1 class="options-page__title">Settings</h1>
      </header>

      <ProviderVisibilitySection />

      <GroupByCompanySection />
      <LabelModeSection />

      <section class="options-section">
        <div class="options-section__header">
          <span class="options-section__icon options-section__icon--chatgpt" aria-hidden="true" />
          <h2 class="options-section__title">ChatGPT</h2>
        </div>
        <p class="options-section__description">
          Override the plan Tokenomics uses to estimate your ChatGPT message
          quotas (only used when exact usage isn't available). Auto-detect reads
          your plan directly from the ChatGPT session — only override if
          detection gets it wrong.
        </p>

        <div class="radio-group" role="radiogroup" aria-label="ChatGPT plan">
          {options.map((opt) => (
            <label
              key={opt.value}
              class="radio-option"
              data-selected={selected === opt.value ? 'true' : 'false'}
            >
              <input
                class="radio-option__input"
                type="radio"
                name="chatgpt-plan"
                value={opt.value}
                checked={selected === opt.value}
                onChange={() => handleChange(opt.value)}
              />
              <span class="radio-option__indicator" aria-hidden="true" />
              <span class="radio-option__body">
                <span class="radio-option__label">{opt.label}</span>
                <span class="radio-option__helper">{opt.helper}</span>
              </span>
            </label>
          ))}
        </div>
      </section>

      <ApiKeySection
        provider="elevenlabs"
        title="ElevenLabs"
        hint="Create one at elevenlabs.io under Developers → API Keys. If you restrict the key, set “User” to “Access”."
      />

      <ApiKeySection
        provider="leonardo"
        title="Leonardo"
        hint="Create one at app.leonardo.ai under API Access (a Leonardo API plan may be required)."
      />

      <section class="options-section">
        <div class="options-section__header">
          <span class="options-section__icon options-section__icon--providers" aria-hidden="true" />
          <h2 class="options-section__title">Tokenomics for Mac</h2>
        </div>
        <p class="options-section__description">
          See all your usage — including Claude Code, Codex, Copilot, and Cursor —
          in your menu bar and desktop widgets.{' '}
          <a
            class="options-section__link"
            href={TRYTOKENOMICS_URL}
            target="_blank"
            rel="noreferrer noopener"
          >
            Get the Mac app →
          </a>
        </p>
      </section>

      <section class="options-section">
        <div class="options-section__header">
          <h2 class="options-section__title">Your data</h2>
        </div>
        <p class="options-section__description">
          Tokenomics only keeps your usage on this computer. Stopping turns off all
          reading and deletes everything it has stored. You’ll be asked again before
          it starts.
        </p>
        <button type="button" class="options-section__danger" onClick={onStop}>
          Stop reading and delete my data
        </button>
      </section>
    </div>
  );
}

// True only in `--diagnostics` builds (build.mjs), so esbuild drops the link
// (and its text) from every normal and store bundle.
declare const __DIAGNOSTICS__: boolean;

/** Testing only: a way into the self-test page without typing its address. */
function SelfTestLink() {
  if (!__DIAGNOSTICS__) return null;
  return (
    <p class="options-page" style={{ paddingBottom: 0 }}>
      <a href="../diagnostics/diagnostics.html">Run self-test</a>
    </p>
  );
}

/** Shows the consent screen until the user agrees, then the settings page. */
function OptionsRoot() {
  // null while the stored answer loads — render nothing rather than flash.
  const [consented, setConsented] = useState<boolean | null>(null);

  useEffect(() => {
    void hasConsent().then(setConsented);
  }, []);

  const handleAgree = async () => {
    await grantConsent();
    const message: ExtensionMessage = { kind: 'CONSENT_GRANTED' };
    await browser.runtime.sendMessage(message).catch(() => undefined);
    setConsented(true);
  };

  const handleStop = async () => {
    await revokeConsentAndClear();
    setConsented(false);
  };

  if (consented === null) return null;
  if (!consented) {
    return (
      <>
        <SelfTestLink />
        <div class="options-page">
          <ConsentScreen onAgree={() => void handleAgree()} />
        </div>
      </>
    );
  }
  return (
    <>
      <SelfTestLink />
      <Options onStop={() => void handleStop()} />
    </>
  );
}

// ── Entry ────────────────────────────────────────────

applyTheme();
window
  .matchMedia('(prefers-color-scheme: dark)')
  .addEventListener('change', applyTheme);

const root = document.getElementById('app');
if (root) render(<OptionsRoot />, root);
