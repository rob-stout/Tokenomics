import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type { ExtensionMessage } from '../messages';
import {
  getGroupByCompany,
  getShowSiteNames,
  getTextSize,
  grantConsent,
  hasConsent,
  revokeConsentAndClear,
  setGroupByCompany,
  setShowSiteNames,
  setTextSize,
} from '../storage';
import { useTextLabels } from '../label-mode';
import { TEXT_LABELS_ONLY } from '../labels';
import { ConsentScreen } from '../popup/components/ConsentScreen';
import { DEFAULT_TEXT_SIZE, TEXT_SIZE_LABELS, type TextSize } from '../text-size';
import { HELP_URL, TRYTOKENOMICS_URL, UNINSTALL_HELP_URL } from '../urls';
import { AboutDetail } from './components/AboutDetail';
import { CoffeeRow } from './components/CoffeeRow';
import { IconBug, IconGroup, IconInfo, IconLabels, IconLaptop, IconStar, IconTextSize, IconTrash } from './components/icons';
import { ProviderDetail } from './components/ProviderDetail';
import { ProviderList } from './components/ProviderList';
import { ReportProblemDetail } from './components/ReportProblemDetail';
import { LinkRow, NavRow, SettingsSection, ToggleRow } from './components/rows';
import { TextSizeDetail } from './components/TextSizeDetail';
import {
  escapeGoesBack,
  hashForRoute,
  navKeyFor,
  routeFromHash,
  type EscapeTarget,
  type SettingsRoute,
} from './options-logic';

// ── Theme ────────────────────────────────────────────

function applyTheme() {
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
}

// ── Preferences ──────────────────────────────────────

/** "Group by company": ChatGPT + Codex CLI and Gemini + Gemini CLI share one tab. */
function GroupByCompanyRow() {
  const [isOn, setIsOn] = useState<boolean>(true);

  useEffect(() => {
    void getGroupByCompany().then(setIsOn);
  }, []);

  const handleChange = (next: boolean) => {
    setIsOn(next);
    void setGroupByCompany(next);
  };

  return (
    <ToggleRow
      icon={<IconGroup />}
      label="Group by company"
      helper="ChatGPT + Codex CLI share a tab, as do Gemini + Gemini CLI."
      checked={isOn}
      switchLabel="Group by company"
      onChange={handleChange}
    />
  );
}

/** "Show names instead of logos" — hidden in logo-free (--text-labels) builds. */
function LabelModeRow() {
  const effective = useTextLabels();
  const [stored, setStored] = useState<boolean | null>(null);

  useEffect(() => {
    void getShowSiteNames().then(setStored);
  }, []);

  if (TEXT_LABELS_ONLY) return null;

  const isOn = stored ?? effective;
  const handleChange = (next: boolean) => {
    setStored(next);
    void setShowSiteNames(next);
  };

  return (
    <ToggleRow
      icon={<IconLabels />}
      label="Show names instead of logos"
      helper="Popup tabs show each provider’s name instead of its logo."
      checked={isOn}
      switchLabel="Show names instead of logos"
      onChange={handleChange}
    />
  );
}

function useTextSizeSetting(): [TextSize, (size: TextSize) => void] {
  const [size, setSize] = useState<TextSize>(DEFAULT_TEXT_SIZE);
  useEffect(() => {
    void getTextSize().then(setSize);
  }, []);
  const change = (next: TextSize) => {
    setSize(next);
    void setTextSize(next);
  };
  return [size, change];
}

// ── Your data ────────────────────────────────────────

/**
 * "Stop reading and delete my data" asks once more, inline, before it acts:
 * focus moves to Cancel (the safe choice), Escape cancels, and focus goes
 * back to the button that opened the question.
 */
function YourDataSection({ onStop }: { onStop: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  useLayoutEffect(() => {
    if (confirming) cancel.current?.focus();
    else if (wasConfirming.current) trigger.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  return (
    <SettingsSection
      id="section-data"
      label="Your data"
      plain
      description={
        <>
          Tokenomics only keeps your usage on this computer. Stopping turns off all reading and deletes everything it
          has stored. You’ll be asked again before it starts.
        </>
      }
      footer={
        <p class="settings-section__note">
          To remove the extension itself,{' '}
          <a class="options-section__link" href={UNINSTALL_HELP_URL} target="_blank" rel="noreferrer noopener">
            see how to remove Tokenomics
          </a>
          .
        </p>
      }
    >
      <div class="data-action">
        {confirming ? (
          <div
            class="confirm"
            role="group"
            aria-labelledby="confirm-delete-title"
            aria-describedby="confirm-delete-body"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setConfirming(false);
              }
            }}
          >
            <p class="confirm__title" id="confirm-delete-title">
              Delete everything Tokenomics has stored?
            </p>
            <p class="confirm__body" id="confirm-delete-body">
              Reading stops now. Your settings and saved usage are deleted from this browser.
            </p>
            <div class="confirm__actions">
              <button type="button" class="button" ref={cancel} onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button type="button" class="button button--danger" onClick={onStop}>
                Delete
              </button>
            </div>
          </div>
        ) : (
          <button type="button" class="button button--danger-outline" ref={trigger} onClick={() => setConfirming(true)}>
            <IconTrash />
            Stop reading and delete my data
          </button>
        )}
      </div>
    </SettingsSection>
  );
}

// ── Home ─────────────────────────────────────────────

interface HomeProps {
  textSize: TextSize;
  version: string;
  onOpen: (route: SettingsRoute) => void;
  onStop: () => void;
}

function Home({ textSize, version, onOpen, onStop }: HomeProps) {
  return (
    <>
      <header class="options-page__header">
        <div class="options-page__wordmark">
          <span class="options-page__wordmark-text">Tokenomics</span>
        </div>
        <h1 class="options-page__title">Settings</h1>
      </header>

      <ProviderList onOpen={(id) => onOpen({ kind: 'provider', id })} />

      <SettingsSection id="section-preferences" label="Preferences">
        <NavRow
          navKey="textSize"
          icon={<IconTextSize />}
          label="Text size"
          helper="How big the popup’s text is"
          value={TEXT_SIZE_LABELS[textSize]}
          onOpen={() => onOpen({ kind: 'textSize' })}
        />
        <GroupByCompanyRow />
        <LabelModeRow />
      </SettingsSection>

      <SettingsSection id="section-learn" label="Learn">
        <LinkRow icon={<IconInfo />} label="How it works" helper="Guides and answers in the help center" href={HELP_URL} />
        <NavRow
          navKey="about"
          icon={<IconStar />}
          label="About Tokenomics"
          helper="Version, privacy policy and source code"
          value={version}
          onOpen={() => onOpen({ kind: 'about' })}
        />
      </SettingsSection>

      <SettingsSection id="section-mac" label="Mac app">
        <LinkRow
          icon={<IconLaptop />}
          label="Tokenomics for Mac"
          helper="See all your usage — including Claude Code, Codex, Copilot, and Cursor — in your menu bar and desktop widgets."
          href={TRYTOKENOMICS_URL}
        />
      </SettingsSection>

      <SettingsSection id="section-support" label="Support">
        <NavRow
          navKey="report"
          icon={<IconBug />}
          label="Report a problem"
          helper="Make a report to copy or share on GitHub"
          onOpen={() => onOpen({ kind: 'report' })}
        />
        {CoffeeRow ? <CoffeeRow /> : null}
      </SettingsSection>

      <YourDataSection onStop={onStop} />
    </>
  );
}

// ── Page ─────────────────────────────────────────────

/** Set on history entries this page pushed, so Back knows it can step back. */
interface DetailHistoryState {
  settingsDetail: true;
}

function pushedByUs(state: unknown): state is DetailHistoryState {
  return !!state && typeof state === 'object' && (state as DetailHistoryState).settingsDetail === true;
}

function Options({ onStop }: { onStop: () => void }) {
  useTextLabels(); // applies <html data-labels> so CSS hides logos in text mode
  const [textSize, setTextSizeValue] = useTextSizeSetting();
  // The address is the source of truth: #provider/claude, #text-size, #about, #report.
  const [route, setRoute] = useState<SettingsRoute>(() => routeFromHash(location.hash));
  const routeRef = useRef(route);
  routeRef.current = route;
  // Which way the last move went, for the enter animation.
  const [direction, setDirection] = useState<'forward' | 'back' | null>(null);
  // Where to put the user back when they leave a detail.
  const returnTo = useRef<{ key: string | null; scrollY: number }>({ key: null, scrollY: 0 });
  const version = browser.runtime.getManifest().version;

  // Browser Back/Forward, swipe, ⌘[ and hand-typed hashes all land here.
  useEffect(() => {
    const sync = () => {
      const next = routeFromHash(location.hash);
      // popstate and hashchange can both fire for one move; the second is a no-op.
      if (hashForRoute(routeRef.current) === hashForRoute(next)) return;
      setDirection(next.kind === 'home' ? 'back' : 'forward');
      setRoute(next);
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
    };
  }, []);

  const open = (next: SettingsRoute) => {
    returnTo.current = { key: navKeyFor(next), scrollY: window.scrollY };
    const state: DetailHistoryState = { settingsDetail: true };
    history.pushState(state, '', hashForRoute(next));
    setDirection('forward');
    setRoute(next);
  };

  // The Back button and Escape take the same path as the browser's Back.
  const back = () => {
    if (pushedByUs(history.state)) {
      history.back();
      return;
    }
    // Opened straight from a link to the page: nothing of ours to step back to.
    history.replaceState(null, '', `${location.pathname}${location.search}`);
    setDirection('back');
    setRoute({ kind: 'home' });
  };

  // A detail starts at the top; the list comes back where it was, with focus on
  // the row that opened the detail.
  useLayoutEffect(() => {
    if (route.kind !== 'home') {
      window.scrollTo(0, 0);
      return;
    }
    const { key, scrollY } = returnTo.current;
    if (!key) return;
    window.scrollTo(0, scrollY);
    document.querySelector<HTMLElement>(`[data-nav="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
    returnTo.current = { key: null, scrollY: 0 };
  }, [route]);

  // Escape goes back, except from a text field with typing in it (a half-pasted key).
  useEffect(() => {
    if (route.kind === 'home') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (!escapeGoesBack(e.target as EscapeTarget | null)) return;
      e.preventDefault();
      back();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [route]);

  const detail = (() => {
    switch (route.kind) {
      case 'provider':
        return <ProviderDetail id={route.id} onBack={back} />;
      case 'textSize':
        return <TextSizeDetail value={textSize} onChange={setTextSizeValue} onBack={back} />;
      case 'about':
        return <AboutDetail onBack={back} />;
      case 'report':
        return <ReportProblemDetail onBack={back} />;
      case 'home':
        return null;
    }
  })();

  // The list stays mounted (hidden) under a detail, so it comes back exactly as
  // it was: no reload, no reshuffle. Each detail mounts fresh for its animation.
  return (
    <div class="options-page">
      <div class={`view home${direction === 'back' ? ' view--back' : ''}`} hidden={route.kind !== 'home'}>
        <Home textSize={textSize} version={version} onOpen={open} onStop={onStop} />
      </div>
      {detail ? (
        <div key={hashForRoute(route)} class="view view--forward">
          {detail}
        </div>
      ) : null}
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
