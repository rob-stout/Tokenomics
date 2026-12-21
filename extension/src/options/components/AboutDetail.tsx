import browser from 'webextension-polyfill';
import { PRIVACY_URL } from '../../consent-copy';
import { browserFromUserAgent } from '../../diagnostics-report';
import { SOURCE_CODE_URL, TRYTOKENOMICS_URL } from '../../urls';
import { IconCode, IconGlobe, IconShield } from './icons';
import { DetailView, LinkRow, SettingsSection } from './rows';

/** Identity screen, after the Mac's About: what this is, which version, where to read more. */
export function AboutDetail({ onBack }: { onBack: () => void }) {
  const version = browser.runtime.getManifest().version;
  const b = browserFromUserAgent(navigator.userAgent);
  const browserText = b.majorVersion !== null ? `${b.name} ${b.majorVersion}` : b.name;

  return (
    <DetailView title="About Tokenomics" onBack={onBack}>
      <div class="about">
        <img class="about__icon" src="../icons/icon-128.png" width={48} height={48} alt="" />
        <div>
          <p class="about__name">Tokenomics</p>
          <p class="about__meta">
            Browser extension · Version {version} · {browserText}
          </p>
        </div>
      </div>
      <p class="about__description">
        Shows how much of your AI plans you’ve used, at a glance, across chat, image, voice and music tools. It reads
        your usage from sites you’re already signed in to and keeps it on this computer.
      </p>

      <SettingsSection id="section-about-links" label="Links">
        <LinkRow icon={<IconGlobe />} label="Website" helper="trytokenomics.com" href={TRYTOKENOMICS_URL} />
        <LinkRow icon={<IconShield />} label="Privacy policy" helper="What Tokenomics reads and keeps" href={PRIVACY_URL} />
        <LinkRow icon={<IconCode />} label="Source code" helper="On GitHub" href={SOURCE_CODE_URL} />
      </SettingsSection>

      <p class="about__legal">
        Tokenomics is not affiliated with, endorsed by, or sponsored by any of the AI providers whose usage data it
        displays. All trademarks are the property of their respective owners.
      </p>
    </DetailView>
  );
}
