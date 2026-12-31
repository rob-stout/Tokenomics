import { render } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type { ExtensionMessage } from '../messages';
import {
  getGroupByCompany,
  getShowSiteNames,
  getPopupColor,
  getTextSize,
  grantConsent,
  hasConsent,
  revokeConsentAndClear,
  setGroupByCompany,
  setShowSiteNames,
  setPopupColor,
  setTextSize,
} from '../storage';
import { useTextLabels } from '../label-mode';
import { TEXT_LABELS_ONLY } from '../labels';
import { ConsentScreen } from '../popup/components/ConsentScreen';
import { DEFAULT_POPUP_COLOR, POPUP_COLOR_LABELS, type PopupColor } from '../popup-color';
import { DEFAULT_TEXT_SIZE, TEXT_SIZE_LABELS, type TextSize } from '../text-size';
import { HELP_URL, TRYTOKENOMICS_URL, UNINSTALL_HELP_URL } from '../urls';
import { AboutDetail } from './components/AboutDetail';
import { CoffeeRow } from './components/CoffeeRow';
import { IconBug, IconColor, IconConnections, IconGroup, IconInfo, IconLabels, IconLaptop, IconStar, IconTextSize, IconTrash } from './components/icons';
import { ProviderDetail } from './components/ProviderDetail';
import { ProviderList } from './components/ProviderList';
import { CompanyDetail } from './components/CompanyDetail';
import { SourceKey } from './components/SourceStatus';
import { companyByKey } from './connections-layout';
import { ReportProblemDetail } from './components/ReportProblemDetail';
import { DetailView, LinkRow, NavRow, SettingsSection, ToggleRow } from './components/rows';
import { useDiagnostics, type DiagnosticsById } from './use-diagnostics';
import { ColorDetail } from './components/ColorDetail';
import { TextSizeDetail } from './components/TextSizeDetail';
import {
  connectedCount,
  escapeGoesBack,
  parentRoute,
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

function usePopupColorSetting(): [PopupColor, (color: PopupColor) => void] {
  const [color, setColor] = useState<PopupColor>(DEFAULT_POPUP_COLOR);
  useEffect(() => {
    void getPopupColor().then(setColor);
  }, []);
  const change = (next: PopupColor) => {
    setColor(next);
    void setPopupColor(next);
  };
  return [color, change];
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

// ── AI Connections ───────────────────────────────────

const IS_MAC = /Mac/i.test(navigator.platform);

interface ConnectionsProps {
  diagnostics: DiagnosticsById | null;
  onOpen: (route: SettingsRoute) => void;
  onBack: () => void;
}

/** Shown services in tab order, then the rest by kind, like the Mac's AI Connections. */
function ConnectionsPage({ diagnostics, onOpen, onBack }: ConnectionsProps) {
  return (
    <DetailView
      title="AI Connections"
      subtitle="Drag to reorder. Turn a service on to show it in the popup."
      meta={<SourceKey />}
      onBack={onBack}
    >
      <section class="settings-section" aria-label="Providers">
        <ProviderList
          diagnostics={diagnostics}
          onOpenProvider={(id) => onOpen({ kind: 'provider', id })}
          onOpenCompany={(key) => onOpen({ kind: 'company', key })}
        />
        <div class="settings-section__footer">
          <p class="settings-section__note">
            In the toolbar popup, {IS_MAC ? '⌘' : 'Ctrl'}-drag a tab to reorder it. Order and visibility sync with the
            Mac app when it’s connected.
          </p>
        </div>
      </section>
    </DetailView>
  );
}

// ── Home ─────────────────────────────────────────────

interface HomeProps {
  textSize: TextSize;
  color: PopupColor;
  version: string;
  diagnostics: DiagnosticsById | null;
  onOpen: (route: SettingsRoute) => void;
  onStop: () => void;
}

function Home({ textSize, color, version, diagnostics, onOpen, onStop }: HomeProps) {
  const connected = diagnostics ? connectedCount(Object.values(diagnostics)) : null;
  return (
    <>
      <header class="options-page__header">
        <div class="options-page__wordmark">
          <span class="options-page__wordmark-text">Tokenomics</span>
        </div>
        <h1 class="options-page__title">Settings</h1>
      </header>

      <SettingsSection id="section-providers" label="Providers">
        <NavRow
          navKey="connections"
          icon={<IconConnections />}
          label="AI Connections"
          helper="Show, hide and order your AI providers"
          value={connected === null ? undefined : `${connected} connected`}
          onOpen={() => onOpen({ kind: 'connections' })}
        />
      </SettingsSection>

      <SettingsSection id="section-preferences" label="Preferences">
        <NavRow
          navKey="textSize"
          icon={<IconTextSize />}
          label="Text size"
          helper="How big the popup’s text is"
          value={TEXT_SIZE_LABELS[textSize]}
          onOpen={() => onOpen({ kind: 'textSize' })}
        />
        <NavRow
          navKey="color"
          icon={<IconColor />}
          label="Color"
          helper="Tokenomics blues or neutral greys"
          value={POPUP_COLOR_LABELS[color]}
          onOpen={() => onOpen({ kind: 'color' })}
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
          helper="See all your usage, including Claude Code, Codex, Gemini CLI, Copilot, Cursor and Grok Bot, in your menu bar and desktop widgets."
          href={TRYTOKENOMICS_URL}
        />
      </SettingsSection>

      <SettingsSection id="section-extras" label="Extras">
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

/** How deep a page sits: Settings 0, its pages 1, a provider's page 2. */
function depth(route: SettingsRoute): number {
  const parent = parentRoute(route);
  return parent ? depth(parent) + 1 : 0;
}

function Options({ onStop }: { onStop: () => void }) {
  useTextLabels(); // applies <html data-labels> so CSS hides logos in text mode
  const [textSize, setTextSizeValue] = useTextSizeSetting();
  const [color, setColorValue] = usePopupColorSetting();
  const diagnostics = useDiagnostics();
  // The address is the source of truth: #connections, #provider/chatgpt, #text-size, #about, #report.
  const [route, setRoute] = useState<SettingsRoute>(() => routeFromHash(location.hash));
  const routeRef = useRef(route);
  routeRef.current = route;
  // Which way the last move went, for the enter animation.
  const [direction, setDirection] = useState<'forward' | 'back' | null>(null);
  // Per list page (Settings, AI Connections): the row that opened the page
  // above it and where the list was scrolled, to put the user back there.
  const returnTo = useRef<Partial<Record<SettingsRoute['kind'], { key: string; scrollY: number }>>>({});
  const version = browser.runtime.getManifest().version;

  const go = (next: SettingsRoute) => {
    setDirection(depth(next) < depth(routeRef.current) ? 'back' : 'forward');
    setRoute(next);
  };

  // An address that names another page (a provider without a page of its
  // own, an unknown hash) is rewritten to the page actually shown.
  const normalizeAddress = (shown: SettingsRoute) => {
    if (location.hash !== hashForRoute(shown)) {
      history.replaceState(history.state, '', `${location.pathname}${location.search}${hashForRoute(shown)}`);
    }
  };
  useEffect(() => normalizeAddress(routeRef.current), []);

  // Browser Back/Forward, swipe, ⌘[ and hand-typed hashes all land here.
  useEffect(() => {
    const sync = () => {
      const next = routeFromHash(location.hash);
      normalizeAddress(next);
      // popstate and hashchange can both fire for one move; the second is a no-op.
      if (hashForRoute(routeRef.current) === hashForRoute(next)) return;
      go(next);
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
    };
  }, []);

  const open = (next: SettingsRoute) => {
    const key = navKeyFor(next);
    if (key) returnTo.current[routeRef.current.kind] = { key, scrollY: window.scrollY };
    const state: DetailHistoryState = { settingsDetail: true };
    history.pushState(state, '', hashForRoute(next));
    go(next);
  };

  // The Back button and Escape take the same path as the browser's Back.
  const back = () => {
    const parent = parentRoute(routeRef.current);
    if (!parent) return;
    if (pushedByUs(history.state)) {
      history.back();
      return;
    }
    // Opened straight from a link to the page: nothing of ours to step back to.
    history.replaceState(null, '', `${location.pathname}${location.search}${hashForRoute(parent)}`);
    go(parent);
  };

  // A page starts at the top; a list comes back where it was, with focus on
  // the row that opened the page above it.
  useLayoutEffect(() => {
    const saved = returnTo.current[route.kind];
    if (saved && direction === 'back') {
      window.scrollTo(0, saved.scrollY);
      document.querySelector<HTMLElement>(`[data-nav="${CSS.escape(saved.key)}"]`)?.focus({ preventScroll: true });
      delete returnTo.current[route.kind];
      return;
    }
    if (route.kind !== 'home') window.scrollTo(0, 0);
    // Back to a page that was already there (opened from a link): say where we are.
    if (direction === 'back') document.querySelector<HTMLElement>('.view:not([hidden]) h1[tabindex]')?.focus({ preventScroll: true });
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
        return (
          <ProviderDetail
            id={route.id}
            diagnostics={diagnostics}
            backLabel={route.from ? companyByKey(route.from)?.title : undefined}
            onBack={back}
          />
        );
      case 'company': {
        const company = companyByKey(route.key);
        return company ? (
          <CompanyDetail
            company={company}
            diagnostics={diagnostics}
            onBack={back}
            onOpenGrouping={() => open({ kind: 'home' })}
            onOpenPool={(id) => open({ kind: 'provider', id, from: company.key })}
          />
        ) : null;
      }
      case 'textSize':
        return <TextSizeDetail value={textSize} onChange={setTextSizeValue} onBack={back} />;
      case 'color':
        return <ColorDetail value={color} onChange={setColorValue} onBack={back} />;
      case 'about':
        return <AboutDetail onBack={back} />;
      case 'report':
        return <ReportProblemDetail onBack={back} />;
      case 'home':
      case 'connections':
        return null;
    }
  })();

  const inConnections = route.kind === 'connections' || route.kind === 'provider' || route.kind === 'company';
  const enter = (shownNow: boolean) => (shownNow && direction === 'back' ? ' view--back' : ' view--forward');

  // The lists stay mounted (hidden) under the pages they open, so they come back
  // exactly as they were: no reload, no reshuffle. Each page mounts fresh for
  // its animation.
  return (
    <div class="options-page">
      <div class={`view home${direction === 'back' ? ' view--back' : ''}`} hidden={route.kind !== 'home'}>
        <Home textSize={textSize} color={color} version={version} diagnostics={diagnostics} onOpen={open} onStop={onStop} />
      </div>
      {inConnections ? (
        <div class={`view${enter(route.kind === 'connections')}`} hidden={route.kind !== 'connections'}>
          <ConnectionsPage diagnostics={diagnostics} onOpen={open} onBack={back} />
        </div>
      ) : null}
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
