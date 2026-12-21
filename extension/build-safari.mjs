/**
 * Safari-only build rules, shared by build.mjs, the coffee-gate test and the
 * App Store preflight (scripts/distribute-appstore.sh).
 *
 * Buy Me a Coffee must not ship in the App Store build (guideline 3.1.1).
 * The Safari build resolves its module to an empty stub, so that holds in
 * every Safari build, watch builds included, without relying on minification
 * to drop a dead branch. `checkSafariBundle` then reads the built files and
 * refuses anything that carries the link, or an inline source map (a watch
 * build, which also embeds the sources).
 *
 * Paths are relative to extension/, the directory every caller runs from.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/** esbuild plugin: swaps modules that must not reach the Safari build for their stubs. */
export function safariStubs() {
  return {
    name: 'safari-stubs',
    setup(build) {
      build.onResolve({ filter: /\/CoffeeRow$/ }, () => ({
        path: resolve('src/options/components/CoffeeRow.safari.ts'),
      }));
    },
  };
}

/** What must never appear in dist-safari, and why. */
export const SAFARI_FORBIDDEN = [
  { pattern: /buymeacoffee/i, reason: 'Buy Me a Coffee link (App Store guideline 3.1.1)' },
  { pattern: /buy me a coffee/i, reason: 'Buy Me a Coffee label (App Store guideline 3.1.1)' },
  { pattern: /sourceMappingURL=data:/, reason: 'inline source map (a --watch build)' },
];

async function listFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(path)));
    else if (/\.(js|html|css|json)$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** Problems in a built Safari bundle, as "file: reason" lines (empty when clean). */
export async function checkSafariBundle(dir) {
  const problems = [];
  for (const file of await listFiles(dir)) {
    const text = await readFile(file, 'utf8');
    for (const { pattern, reason } of SAFARI_FORBIDDEN) {
      if (pattern.test(text)) problems.push(`${file}: ${reason}`);
    }
  }
  return problems;
}

// `node build-safari.mjs check [dir]` — exit 1 when the built bundle has a problem.
if (process.argv[1]?.endsWith('build-safari.mjs') && process.argv[2] === 'check') {
  const dir = process.argv[3] ?? 'dist-safari';
  const problems = await checkSafariBundle(dir);
  if (problems.length > 0) {
    console.error(`${dir} must not ship:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`${dir}: no Buy Me a Coffee, no inline source maps`);
}
