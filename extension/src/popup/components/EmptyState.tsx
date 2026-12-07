import { PROVIDER_META, type ProviderId } from '../../types';
import { isWebProvider, SIGN_IN, COUNT_LOCALLY, tabWaitCta, tabWaitEmptyCopy, type TabWaitState } from '../popup-logic';
import { joinHosts } from '../../site-access';

/** Safari hasn't granted some of the provider's sites (see site-access.ts). */
export interface SiteAccessNeed {
  /** `blocked`: we asked, and Safari still says no (the user denied it before). */
  state: 'needed' | 'blocked';
  hosts: string[];
}

interface Props {
  provider: ProviderId;
  /** Set only in the Safari build, when the provider's sites aren't all allowed. */
  access?: SiteAccessNeed;
  /** Asks Safari for the missing sites. Must run straight from the click (user gesture). */
  onAllow?: () => void;
  /** When true, this provider's data comes from the Mac app — show the Mac install CTA. */
  isNativeSource?: boolean;
  /** The site refused the last read: the user was signed out or the session expired. */
  signedOut?: boolean;
  /** Safari only: waiting for the site to be opened or its tab reloaded. */
  tabWait?: TabWaitState;
  /** Reloads the site's tab and brings it forward (needs-reload). Runs from the click. */
  onReloadTab?: () => void;
}

const COMING_SOON: ReadonlySet<ProviderId> = new Set([]);
const TRYTOKENOMICS_URL = 'https://trytokenomics.com';

export function EmptyState({ provider, isNativeSource = false, signedOut = false, access, onAllow, tabWait, onReloadTab }: Props) {
  const meta = PROVIDER_META[provider];

  // Native-only providers (copilot, cursor, gemini) have no web reader — their
  // usage is read locally by the Mac app, so point there, not at a website.
  if (isNativeSource || !isWebProvider(provider)) {
    return (
      <div class="empty-state">
        <p class="empty-state__copy">
          {meta.displayName} is tracked by the Tokenomics Mac app, not the browser. Install the app and it shows up here.
        </p>
        <a
          class="empty-state__cta"
          href={TRYTOKENOMICS_URL}
          target="_blank"
          rel="noreferrer noopener"
        >
          Get the Mac app →
        </a>
      </div>
    );
  }

  // Before the sign-in copy: a signed-in user whose sites Safari hasn't allowed
  // must not be told to sign in.
  if (access?.state === 'blocked') {
    return (
      <div class="empty-state">
        <p class="empty-state__copy">
          Safari is blocking Tokenomics on {joinHosts(access.hosts)}. To fix it, open Safari › Settings › Websites, choose Tokenomics, and set {access.hosts.length > 1 ? 'them' : 'it'} to Allow.
        </p>
      </div>
    );
  }
  if (access?.state === 'needed') {
    return (
      <div class="empty-state">
        <p class="empty-state__copy">
          Safari needs your OK before Tokenomics can read your {meta.displayName} usage.
        </p>
        <button type="button" class="empty-state__cta" onClick={onAllow}>
          Allow in Safari
        </button>
      </div>
    );
  }

  const signIn = SIGN_IN[provider];
  const site = signIn ?? COUNT_LOCALLY[provider];
  if (signedOut && site) {
    return (
      <div class="empty-state">
        <p class="empty-state__copy">
          You’re signed out of {site.site}, or your session expired. Sign in again to see your {meta.displayName} usage here.
        </p>
        <a
          class="empty-state__cta"
          href={site.url}
          target="_blank"
          rel="noreferrer noopener"
        >
          Open {site.site} →
        </a>
      </div>
    );
  }

  // After "signed out" (a real answer from the site's own tab), before the
  // sign-in copy: a Safari user may well be signed in, with no tab open.
  if (tabWait && site) {
    return (
      <div class="empty-state">
        <p class="empty-state__copy">{tabWaitEmptyCopy(tabWait, meta.displayName, site.site)}</p>
        {tabWait === 'needs-reload' && onReloadTab ? (
          <button type="button" class="empty-state__cta" onClick={onReloadTab}>
            {tabWaitCta(tabWait, site.site)}
          </button>
        ) : (
          <a
            class="empty-state__cta"
            href={site.url}
            target="_blank"
            rel="noreferrer noopener"
          >
            {tabWaitCta('no-tab', site.site)}
          </a>
        )}
      </div>
    );
  }

  if (signIn) {
    return (
      <div class="empty-state">
        <p class="empty-state__copy">
          Tokenomics reads your {meta.displayName} usage from the web. Sign in to {signIn.site} to see it here.
        </p>
        <a
          class="empty-state__cta"
          href={signIn.url}
          target="_blank"
          rel="noreferrer noopener"
        >
          Open {signIn.site} →
        </a>
      </div>
    );
  }

  const countLocally = COUNT_LOCALLY[provider];
  if (countLocally) {
    return (
      <div class="empty-state">
        <p class="empty-state__copy">
          Tokenomics counts your ChatGPT usage as you chat. Open {countLocally.site} and send a message.
        </p>
        <a
          class="empty-state__cta"
          href={countLocally.url}
          target="_blank"
          rel="noreferrer noopener"
        >
          Open {countLocally.site} →
        </a>
      </div>
    );
  }

  if (COMING_SOON.has(provider)) {
    return (
      <div class="empty-state">
        <p class="empty-state__copy">Coming in the next update.</p>
      </div>
    );
  }

  return (
    <div class="empty-state">
      <p class="empty-state__copy">
        {meta.displayName} is tracked by the Tokenomics Mac app.
      </p>
      <a
        class="empty-state__cta"
        href={TRYTOKENOMICS_URL}
        target="_blank"
        rel="noreferrer noopener"
      >
        Get the Mac app →
      </a>
    </div>
  );
}

