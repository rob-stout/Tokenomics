/**
 * Buy Me a Coffee: Chrome and Edge only. A tip link in an App Store app risks
 * guideline 3.1.1 (digital purchases outside in-app purchase), so the Safari
 * build must not contain it at all, not merely hide it. `__SAFARI_BUILD__` is
 * a build-time constant (build.mjs), so esbuild folds this to `null` and drops
 * the component, its text and its URL from dist-safari; options/coffee-gate
 * test and the build check hold that.
 */

import { IconCup } from './icons';
import { LinkRow } from './rows';

declare const __SAFARI_BUILD__: boolean;

export const CoffeeRow = __SAFARI_BUILD__
  ? null
  : function CoffeeRow() {
      return (
        <LinkRow
          icon={<IconCup />}
          label="Buy Me a Coffee"
          helper="Tokenomics is free. A tip helps keep it going."
          // Same page as the Mac app's Settings › Buy Me a Coffee.
          href="https://buymeacoffee.com/robstout"
        />
      );
    };
