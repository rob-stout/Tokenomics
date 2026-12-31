/**
 * "Needs the Mac app" on a provider or company page: the phrase, one line on
 * why, and the link(s) to get it (requirements.ts, same words as the popup).
 */

import type { Requirement } from '../../requirements';

export function RequirementBlock({ requirement, compact = false }: { requirement: Requirement; compact?: boolean }) {
  return (
    <div class={`requirement-block${compact ? ' requirement-block--compact' : ''}`}>
      {compact ? null : <p class="requirement-block__phrase">{requirement.phrase}</p>}
      {compact ? null : <p class="requirement-block__why">{requirement.why}</p>}
      <div class="requirement-block__links">
        {requirement.links.map((link) => (
          <a key={link.href} class="requirement-block__link" href={link.href} target="_blank" rel="noreferrer noopener">
            {link.label} →
          </a>
        ))}
      </div>
    </div>
  );
}
