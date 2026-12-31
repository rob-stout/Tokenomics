/**
 * "Needs the Mac app" in the popup: the phrase, one line on why, and the
 * link(s) to get it. Same words as the settings rows (requirements.ts).
 */

import type { Requirement } from '../../requirements';

export function RequirementNote({ requirement }: { requirement: Requirement }) {
  return (
    <div class="empty-state requirement">
      <p class="requirement__phrase">{requirement.phrase}</p>
      <p class="empty-state__copy">{requirement.why}</p>
      {requirement.links.map((link) => (
        <a key={link.href} class="empty-state__cta" href={link.href} target="_blank" rel="noreferrer noopener">
          {link.label} →
        </a>
      ))}
    </div>
  );
}
