import * as esbuild from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { safariStubs } from './build-safari.mjs';

const watch = process.argv.includes('--watch');
// Safari Web Extensions ship as a native-app resource bundle rather than a
// Chrome Web Store upload. The Safari build drops the Chrome-only `key` field
// and runs the background as a non-persistent page with a classic
// (non-module) script instead of a service worker (see safariBackground). Everything else — the
// bundling of content scripts, popup, and options — is identical, so this
// mode reuses the exact same esbuild steps with one output dir and one extra
// background-script context.
const safari = process.argv.includes('--safari');
// Chrome Web Store / Edge Add-ons upload: same build as `dist/`, minus the
// manifest `key` (the stores assign the ID and reject a pinned one), zipped
// into release/ ready to upload.
const store = process.argv.includes('--store');
// Logo-free build: site names replace vendor logos everywhere, the provider
// logo files are left out of the package, and the options toggle is hidden.
// Combinable with --safari / --store. Output dirs are unchanged, so don't ship
// a --text-labels build from a dir you also use for the logo build.
const textLabels = process.argv.includes('--text-labels');
// Self-test build: adds diagnostics/diagnostics.html and the background's
// DIAGNOSTICS_RUN handler (src/diagnostics/). For testing only, never for a
// store: combine with --safari to run it in Safari. Writes to the same output
// dir, so rebuild without the flag before packaging anything.
const diagnostics = process.argv.includes('--diagnostics');
if (diagnostics && store) {
  console.error('--diagnostics is for testing only and cannot be combined with --store.');
  process.exit(1);
}
const outdir = safari ? 'dist-safari' : store ? 'dist-store' : 'dist';

// Self-test builds stamp their lines with the commit and build time, so a run
// from a fresh build can be told from one by an older copy still loaded.
function buildStamp() {
  let hash = 'nogit';
  try {
    hash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    // Not a git checkout: the time alone still tells builds apart.
  }
  return `${hash} ${new Date().toISOString()}`;
}

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

const shared = {
  bundle: true,
  outdir,
  target: 'chrome120',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  logLevel: 'info',
  sourcemap: watch ? 'inline' : false,
  // Store builds ship unminified: the stores allow minification, but readable
  // code gets through first-time review faster (and reviewers read this code).
  minify: !watch && !store,
  // Shipped builds drop console.log/debug — several readers log raw usage
  // payloads, which shouldn't sit in a user's DevTools. Errors/warnings stay.
  pure: store || safari ? ['console.log', 'console.debug'] : [],
  // `pure` calls are only removed during syntax minification; this keeps
  // names and whitespace intact so the store build stays readable.
  minifySyntax: !watch,
  define: {
    __TEXT_LABELS_ONLY__: String(textLabels),
    __SAFARI_MAIN_WORLD_SCRIPTS__: 'null',
    // Every bundle (popup, options, background) can tell it's the Safari build.
    __SAFARI_BUILD__: String(safari),
    // False everywhere but --diagnostics, so the self-test code is dropped.
    __DIAGNOSTICS__: String(diagnostics),
    // Empty outside --diagnostics; only the self-test reads it.
    __BUILD_STAMP__: JSON.stringify(diagnostics ? buildStamp() : ''),
  },
};

// Safari honours manifest `world: "MAIN"` only from Safari 18, but the app
// runs on macOS 14 (Safari 17). So the Safari build takes those entries out of
// the manifest and its background registers them with
// scripting.registerContentScripts (MAIN world since Safari 16.4) on every
// Safari version, never both routes (src/main-world-scripts.ts).
const safariMainWorldScripts = safari
  ? JSON.parse(await readFile('src/manifest.json', 'utf8')).content_scripts.filter((cs) => cs.world === 'MAIN')
  : [];

// SW + popup ship as ES modules (the SW manifest declares `type: module`).
// On Safari, background.js is bundled separately below (classic script for
// the background page) — omitted here so it isn't double-built.
const moduleCtx = await esbuild.context({
  ...shared,
  entryPoints: {
    ...(safari ? {} : { background: 'src/background.ts' }),
    'popup/popup': 'src/popup/popup.tsx',
    'options/options': 'src/options/options.tsx',
    ...(diagnostics ? { 'diagnostics/diagnostics': 'src/diagnostics/diagnostics.ts' } : {}),
  },
  format: 'esm',
  // Safari: Buy Me a Coffee resolves to an empty stub (build-safari.mjs).
  plugins: safari ? [safariStubs()] : [],
});

// Safari's background is a page that loads background.js with a classic
// <script> (see safariBackground), so the Safari build bundles the same
// background.ts entry point as a classic IIFE, matching how content scripts
// are already built below. No source changes needed:
// esbuild's `format` option only controls the output wrapper, not what
// import syntax the input may use.
const backgroundCtx = safari
  ? await esbuild.context({
      ...shared,
      entryPoints: { background: 'src/background.ts' },
      format: 'iife',
      define: { ...shared.define, __SAFARI_MAIN_WORLD_SCRIPTS__: JSON.stringify(safariMainWorldScripts) },
    })
  : null;

// Content scripts must be classic scripts — Chrome rejects ESM in this slot.
const contentCtx = await esbuild.context({
  ...shared,
  entryPoints: {
    'content/chatgpt-watch': 'src/content/chatgpt-watch.ts',
    'content/gemini-main': 'src/content/gemini-main.ts',
    'content/gemini-watch': 'src/content/gemini-watch.ts',
    'content/elevenlabs-grab': 'src/content/elevenlabs-grab.ts',
    'content/leonardo-main': 'src/content/leonardo-main.ts',
    'content/leonardo-watch': 'src/content/leonardo-watch.ts',
    'content/suno-watch': 'src/content/suno-watch.ts',
    'content/activity-watch': 'src/content/activity-watch.ts',
  },
  format: 'iife',
});

await Promise.all([
  moduleCtx.rebuild(),
  contentCtx.rebuild(),
  ...(backgroundCtx ? [backgroundCtx.rebuild()] : []),
]);

/**
 * Safari runs the background as a non-persistent page, not a service worker.
 * In Safari's extension process the service worker runs on the main thread,
 * and putting a CryptoKey into IndexedDB there deadlocks the whole extension
 * (sampled on Safari 27.2; see docs/bug-audit/safari-crypto-timeouts.md). A
 * page takes a different key-wrapping route, and it also gets live CORS grants
 * and Safari's relaxed third-party cookie handling, which a worker doesn't.
 *
 * WebKit (WebExtension::populateBackgroundPropertiesIfNeeded) accepts
 * `background.scripts` under manifest_version 3 and generates a page with a
 * classic <script> per entry (no `type: "module"`, so background.js stays the
 * IIFE bundled above). `persistent` must be false in MV3 (true is an error);
 * it is written out to say so. Apple: "Your background page must be
 * nonpersistent or you must declare your background script as a service
 * worker if you're using manifest version 3."
 */
function safariBackground() {
  return { scripts: ['background.js'], persistent: false };
}

if (safari) {
  // Safari-only manifest transform: drop the Chrome-only `key` (extension-ID
  // pinning) and swap the service worker for a background page (above).
  // Everything else in the manifest is identical.
  // `options_ui.open_in_tab` is ignored (Safari always opens options in a tab).
  // The `world: "MAIN"` entries move to runtime registration (see above),
  // which uses the `scripting` permission (declared for every browser).
  // `setBadgeBackgroundColor` is a no-op on Safari, so its badge uses Safari's
  // own colour.
  const manifest = JSON.parse(await readFile('src/manifest.json', 'utf8'));
  delete manifest.key;
  manifest.background = safariBackground();
  manifest.content_scripts = manifest.content_scripts.filter((cs) => cs.world !== 'MAIN');
  await writeFile(`${outdir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
} else if (store) {
  const manifest = JSON.parse(await readFile('src/manifest.json', 'utf8'));
  delete manifest.key;
  await writeFile(`${outdir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
} else {
  await cp('src/manifest.json', `${outdir}/manifest.json`);
}

await cp('src/popup/index.html', `${outdir}/popup/index.html`);
await cp('src/popup/popup.css', `${outdir}/popup/popup.css`);
for (const css of ['tokens.css', 'colors.generated.css']) await cp(`src/popup/${css}`, `${outdir}/popup/${css}`);
await mkdir(`${outdir}/options`, { recursive: true });
await cp('src/options/index.html', `${outdir}/options/index.html`);
// options.css @imports tokens.css relatively, so it and its own import must sit next to it.
for (const css of ['tokens.css', 'colors.generated.css']) await cp(`src/popup/${css}`, `${outdir}/options/${css}`);
// options.css is bundled by esbuild as CSS (since it's a sibling to the TSX
// entrypoint); the browser also needs the raw file for the HTML <link>.
await cp('src/options/options.css', `${outdir}/options/options.css`);
if (diagnostics) await cp('src/diagnostics/diagnostics.html', `${outdir}/diagnostics/diagnostics.html`);
if (existsSync('src/icons')) {
  await cp('src/icons', `${outdir}/icons`, {
    recursive: true,
    // Vendor logos stay out of a --text-labels package entirely (the Tokenomics
    // app icons at icons/*.png are ours and stay).
    filter: (src) => !(textLabels && src.includes('/icons/providers')),
  });
}

if (watch) {
  console.log('Watching for changes…');
  await Promise.all([moduleCtx.watch(), contentCtx.watch(), ...(backgroundCtx ? [backgroundCtx.watch()] : [])]);
} else {
  await Promise.all([moduleCtx.dispose(), contentCtx.dispose(), ...(backgroundCtx ? [backgroundCtx.dispose()] : [])]);
  console.log(`Build complete → ${outdir}/`);
  if (diagnostics) {
    console.warn(`SELF-TEST BUILD in ${outdir}/ (diagnostics/diagnostics.html). Rebuild without --diagnostics before packaging.`);
  }
}

if (store) {
  const { version } = JSON.parse(await readFile('src/manifest.json', 'utf8'));
  const zipPath = `release/tokenomics-chrome-${version}.zip`;
  await mkdir('release', { recursive: true });
  await rm(zipPath, { force: true });
  // Zip the folder's *contents* — the stores want manifest.json at the zip root.
  execFileSync('zip', ['-r', '-X', '-q', `../${zipPath}`, '.', '-x', '.DS_Store'], { cwd: outdir });
  console.log(`Store package → ${zipPath}`);
}
