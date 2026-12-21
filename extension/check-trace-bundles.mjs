// Checks that the read-trace log-line formatter (diagnostics builds only)
// was compiled out of the given build directories. Run after a build:
//   node check-trace-bundles.mjs dist dist-safari            → must be absent
//   node check-trace-bundles.mjs --present dist-safari       → must be present (a --diagnostics build)
// Exits 1 when a check fails.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const MARKER = 'trace line: no steps recorded';
const args = process.argv.slice(2);
const wantPresent = args.includes('--present');
const dirs = args.filter((a) => a !== '--present');

async function jsFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await jsFiles(path)));
    else if (entry.name.endsWith('.js')) out.push(path);
  }
  return out;
}

let failed = false;
for (const dir of dirs) {
  const hits = [];
  for (const file of await jsFiles(dir)) {
    if ((await readFile(file, 'utf8')).includes(MARKER)) hits.push(file);
  }
  const ok = wantPresent ? hits.length > 0 : hits.length === 0;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${dir}: trace log-line formatter ${hits.length > 0 ? `present in ${hits.join(', ')}` : 'absent'}`);
  if (!ok) failed = true;
}
process.exit(failed ? 1 : 0);
