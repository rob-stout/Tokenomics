// Opens every screen in light and dark at all three text sizes, in Full Color, and over a near-black desktop: checks for clipped or
// overflowing content, script errors and accessibility problems, and saves a picture of each.
//   node tests/screens.mjs [output folder]
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ui = join(import.meta.dirname, '..');
const out = process.argv[2] ?? join(ui, 'shots');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

// On Windows use Edge, the engine WebView2 runs on, with the real Segoe font.
const browser = await chromium.launch({
  ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
  args: ['--allow-file-access-from-files'],
});
const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 520, height: 900 }, reducedMotion: 'reduce' });
const problems = [];

const probe = await context.newPage();
probe.on('pageerror', e => problems.push(`script error: ${e.message}`));
const open = (page, query) => page.goto(`${pathToFileURL(join(ui, 'dist/demo.html'))}?${new URLSearchParams(query)}`);
await open(probe, {});
const names = await probe.evaluate(() => import('./screens.js').then(m => Object.keys(m.screens)));

const jobs = names.flatMap(screen => ['light', 'dark'].flatMap(theme => [
  ...['compact', 'medium', 'large'].map(size => ({ screen, theme, size })),
  { screen, theme, size: 'compact', color: 'full' },
  ...(theme === 'light' ? [{ screen, theme, size: 'compact', behind: '#161618' }] : []), // the dark panel is solid
]));
async function worker() {
  const page = await context.newPage();
  let name = '';
  page.on('pageerror', e => problems.push(`${name}: script error: ${e.message}`));
  for (let job; (job = jobs.shift());) {
    name = `${job.screen}-${job.theme}-${job.size}${job.color ? '-full-color' : ''}${job.behind ? '-dark-desktop' : ''}`;
    await open(page, job);
    await page.evaluate(() => document.fonts.ready);
    const clipped = await page.evaluate(() => {
      const panel = document.querySelector('.panel');
      const edge = panel.getBoundingClientRect().right;
      return [...panel.querySelectorAll('*')].filter(el => !el.closest('.strip') && el.getClientRects().length
        && (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline' || el.getBoundingClientRect().right > edge + 0.5))
        .map(el => `${el.className || el.tagName} "${el.textContent.slice(0, 40)}"`);
    });
    const blank = await page.evaluate(() => [...document.querySelectorAll('.icon')].filter(el => !getComputedStyle(el).maskImage.startsWith('url(')).length);
    if (blank) problems.push(`${name}: ${blank} icons without a picture`);
    clipped.forEach(c => problems.push(`${name}: cut off: ${c}`));
    await page.evaluate(axe);
    const { violations } = await page.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }));
    for (const v of violations) problems.push(`${name}: ${v.id}: ${v.nodes.map(n => `${n.target} ${n.any[0]?.message ?? ''}`).slice(0, 2).join('; ')}`);
    await page.locator('.panel').screenshot({ path: join(out, `${name}.png`) });
  }
}
const total = jobs.length + 1;
// Settings › Color: choosing Full Color repaints the panel and is still set after going back.
await open(probe, { theme: 'light' });
const fill = () => probe.evaluate(() => getComputedStyle(document.querySelector('.fill')).backgroundColor);
const before = await fill();
for (const name of ['Settings', /^Color/, 'Full Color', 'Settings', 'Back']) await probe.getByRole('button', { name, exact: true }).click();
if (before !== 'rgba(0, 0, 0, 0.25)' || await fill() !== 'rgb(47, 132, 191)') problems.push(`Color setting: bar went from ${before} to ${await fill()}`);

await Promise.all(Array.from({ length: 4 }, worker));
await browser.close();
console.log(`${total} screens checked, ${problems.length} problems`);
problems.forEach(p => console.log('  ' + p));
process.exitCode = problems.length ? 1 : 0;
