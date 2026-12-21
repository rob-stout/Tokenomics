/**
 * Checks, in the BUILT background bundles, that the functions the background
 * injects into a page with `scripting.executeScript({ func })` are
 * self-contained: executeScript sends only a function's own source, so any
 * reference to a bundle-level name would throw in the page. Each one is cut
 * out of the bundle by a marker it contains, then run on its own in a bare
 * vm context with only the page globals it may use.
 *
 * Usage: node check-injected-functions.mjs dist dist-safari
 */
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const CASES = [
  {
    name: 'gemini one-shot (fetchGeminiUsageInPage)',
    marker: 'location.hostname!=="gemini.google.com"',
    page: { location: { hostname: 'gemini.google.com' } },
    args: [10, 10],
    expect: { status: 'no-tokens' },
  },
  {
    name: 'suno one-shot (fetchSunoBillingInPage)',
    marker: 'location.hostname!=="suno.com"',
    page: { location: { hostname: 'suno.com' }, document: { cookie: '' } },
    args: ['https://example.invalid/', [], 10],
    expect: { status: 'no-token' },
  },
];

/** The whole `async function …(…){…}` around `index`, by brace matching (outside strings). */
function functionAround(source, index) {
  const start = source.lastIndexOf('async function', index);
  if (start < 0) return null;
  const open = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  let quote = null;
  for (let i = open; i < source.length; i += 1) {
    const c = source[i];
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth += 1;
    else if (c === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  return null;
}

let failed = false;
for (const dir of process.argv.slice(2)) {
  const source = await readFile(`${dir}/background.js`, 'utf8');
  for (const c of CASES) {
    const at = source.indexOf(c.marker);
    const fn = at < 0 ? null : functionAround(source, at);
    if (!fn) {
      console.error(`FAIL ${dir}: ${c.name} not found in background.js`);
      failed = true;
      continue;
    }
    try {
      const ctx = { ...c.page, setTimeout, clearTimeout, AbortController, URLSearchParams };
      ctx.window = ctx;
      const result = JSON.stringify(await runInNewContext(`(${fn})`, ctx)(...c.args));
      if (result !== JSON.stringify(c.expect)) throw new Error(`returned ${result}`);
      console.log(`ok   ${dir}: ${c.name} runs on its own`);
    } catch (err) {
      console.error(`FAIL ${dir}: ${c.name} is not self-contained: ${err?.message ?? err}`);
      failed = true;
    }
  }
}
if (failed) process.exit(1);
