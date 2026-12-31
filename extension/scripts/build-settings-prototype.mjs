// Builds the Settings review prototype: ONE self-contained HTML file that runs
// the real Settings and popup code (both Chrome/Edge and Safari variants)
// against a fake browser.* in the page, with a review panel around it.
// Dev-only: not part of any extension build, and nothing here goes into dist*.
//
//   node scripts/build-settings-prototype.mjs ["path/to/Settings prototype.html"]
//
// Default output: dist-prototype/Settings prototype.html (git-ignored).
// Run from extension/.

import * as esbuild from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { safariStubs } from '../build-safari.mjs';

const out = process.argv[2] ?? 'dist-prototype/Settings prototype.html';
const here = 'scripts/settings-prototype';

function commit() {
  try {
    const hash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--', 'src'], { encoding: 'utf8' }).trim() !== '';
    return dirty ? `${hash}+changes` : hash;
  } catch {
    return 'unknown';
  }
}

/** Same defines as build.mjs for a normal (not self-test, not text-label) build. */
async function bundle(entry, safari) {
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'chrome120',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    minify: true,
    logLevel: 'warning',
    define: {
      __TEXT_LABELS_ONLY__: 'false',
      __SAFARI_MAIN_WORLD_SCRIPTS__: 'null',
      __SAFARI_BUILD__: String(safari),
      __DIAGNOSTICS__: 'false',
      __BUILD_STAMP__: '""',
    },
    plugins: safari ? [safariStubs()] : [],
  });
  return result.outputFiles[0].text;
}

/** Every icon the pages reference, as data URIs, keyed by its ../icons/… path. */
async function iconMap() {
  const map = new Map();
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        const type = { '.svg': 'image/svg+xml', '.png': 'image/png' }[extname(entry.name)];
        if (!type) continue;
        const data = await readFile(path);
        map.set(`../icons/${path.slice('src/icons/'.length)}`, `data:${type};base64,${data.toString('base64')}`);
      }
    }
  };
  await walk('src/icons');
  return map;
}

/** Points every ../icons/… reference at its data URI, so nothing is fetched. */
function inlineIcons(text, icons) {
  return text.replace(/\.\.\/icons\/[A-Za-z0-9._/-]+\.(?:svg|png)/g, (path) => {
    const uri = icons.get(path);
    if (!uri) throw new Error(`prototype: no icon file for ${path}`);
    return uri;
  });
}

const stripImports = (css) => css.replace(/@import\s+['"][^'"]+['"];?/g, '');

const icons = await iconMap();
const tokens = (await readFile('src/popup/colors.generated.css', 'utf8')) + stripImports(await readFile('src/popup/tokens.css', 'utf8'));
const optionsCss = inlineIcons(tokens + stripImports(await readFile('src/options/options.css', 'utf8')), icons);
// The popup window sizes itself to its content; in a frame, the 100vh floor
// would make the content the frame's size instead, so it's lifted here.
const popupCss = inlineIcons(
  `${tokens}${stripImports(await readFile('src/popup/popup.css', 'utf8'))}\n.popup { min-height: 0; }\n`,
  icons,
);

const [optionsChromium, optionsSafari, popupChromium, popupSafari] = await Promise.all([
  bundle('src/options/options.tsx', false),
  bundle('src/options/options.tsx', true),
  bundle('src/popup/popup.tsx', false),
  bundle('src/popup/popup.tsx', true),
]);

const { version } = JSON.parse(await readFile('src/manifest.json', 'utf8'));
const data = {
  version,
  commit: commit(),
  builtAt: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
  bundles: {
    options: { chromium: inlineIcons(optionsChromium, icons), safari: inlineIcons(optionsSafari, icons) },
    popup: { chromium: inlineIcons(popupChromium, icons), safari: inlineIcons(popupSafari, icons) },
  },
  optionsCss,
  popupCss,
  mock: await readFile(join(here, 'mock.js'), 'utf8'),
};

// JSON inside a <script>: "</" is escaped so no string can close the tag.
const payload = JSON.stringify(data).replace(/<\//g, '<\\/');
const panel = (await readFile(join(here, 'panel.js'), 'utf8')).replace(/<\/script/gi, '<\\/script');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Tokenomics Settings — prototype (${version}, ${data.commit})</title>
<style>
  html, body { margin: 0; min-height: 100vh; }
  body { font: 12px -apple-system, system-ui, sans-serif; background: #d9d9d9; }
  html[data-theme='dark'] body { background: #1c1c1c; }
  .stage { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: center; gap: 32px;
    padding: calc(var(--panel-height, 80px) + 24px) 24px 48px; }
  .pane { display: flex; flex-direction: column; gap: 6px; }
  .pane[hidden] { display: none; }
  .pane__label { margin: 0; color: #555; }
  html[data-theme='dark'] .pane__label { color: #aaa; }
  iframe { display: block; border: 0; border-radius: 10px; box-shadow: 0 8px 30px rgba(0, 0, 0, 0.25); background: transparent; }
  .pane--settings iframe { height: calc(100vh - var(--panel-height, 80px) - 96px); min-height: 480px; }
  .pane--popup iframe { width: 400px; height: 320px; }
</style>
</head>
<body>
<script>window.__TOK = ${payload};</script>
<script>${panel}</script>
</body>
</html>
`;

await mkdir(dirname(out), { recursive: true });
await writeFile(out, html);
console.log(`Settings prototype → ${out} (${Math.round(html.length / 1024)} KB, commit ${data.commit})`);
