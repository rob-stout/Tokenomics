import { useEffect, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type { ChatGPTPlan } from '../../chatgpt';
import type { ExtensionMessage } from '../../messages';
import { getChatGPTPlanAuto, getChatGPTPlanOverride } from '../../storage';
import { SettingsSection } from './rows';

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

/** ChatGPT's plan override, used for the message estimate when exact usage isn’t available. */
export function ChatGPTPlanSection() {
  const [autoPlan, setAutoPlan] = useState<ChatGPTPlan>('unknown');
  // null means no override is set (radio shows 'auto').
  // 'unknown' is never a valid override value so we narrow to PlanChoice.
  const [override, setOverride] = useState<Exclude<PlanChoice, 'auto'> | null>(null);

  // Load initial values from storage.
  useEffect(() => {
    void Promise.all([getChatGPTPlanAuto(), getChatGPTPlanOverride()]).then(([auto, ov]) => {
      setAutoPlan(auto);
      // getChatGPTPlanOverride already filters 'unknown' to null, but the
      // return type is ChatGPTPlan | null. Cast to our narrower type.
      const validOverride =
        ov !== null && OVERRIDE_PLANS.includes(ov) ? (ov as Exclude<PlanChoice, 'auto'>) : null;
      setOverride(validOverride);
    });
  }, []);

  // Keep the auto-detect label fresh if the SW re-detects while the page is open.
  useEffect(() => {
    const handler = (changes: Record<string, browser.Storage.StorageChange>, area: string) => {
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
    // Updated immediately for a snappy feel; the background stores it.
    setOverride(choice === 'auto' ? null : choice);

    const message: ExtensionMessage = {
      kind: 'CHATGPT_SET_PLAN',
      plan: choice,
    };
    void browser.runtime.sendMessage(message).catch((err: unknown) => {
      console.warn('[tokenomics:options] SET_PLAN failed', err);
    });
  };

  return (
    <SettingsSection
      id="section-chatgpt-plan"
      label="Plan"
      description={
        <>
          Override the plan Tokenomics uses to estimate your ChatGPT message quotas (only used when exact usage
          isn’t available). Auto-detect reads your plan directly from the ChatGPT session — only override if
          detection gets it wrong.
        </>
      }
    >
      <div class="radio-group" role="radiogroup" aria-label="ChatGPT plan">
        {buildOptions(autoPlan).map((opt) => (
          <label key={opt.value} class="radio-option" data-selected={selected === opt.value ? 'true' : 'false'}>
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
    </SettingsSection>
  );
}
