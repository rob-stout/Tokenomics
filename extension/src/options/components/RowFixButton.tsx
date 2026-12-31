/**
 * Stands where a row's switch would be while the pool can't be read yet:
 * Safari's Allow, or a link to what's missing ("Get the Mac app →", "Sign in →").
 */

import type { RowFix } from '../connections-layout';

interface Props {
  fix: RowFix;
  name: string;
  onAllow: () => void;
}

export function RowFixButton({ fix, name, onAllow }: Props) {
  if (fix.kind === 'allow') {
    return (
      <button type="button" class="row-action" aria-label={`Allow access to ${name} in Safari`} onClick={onAllow}>
        Allow
      </button>
    );
  }
  return (
    <a class="row-action" href={fix.href} target="_blank" rel="noopener noreferrer" aria-label={`${fix.label} for ${name}`}>
      {fix.label} →
    </a>
  );
}
