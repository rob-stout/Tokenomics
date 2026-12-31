#!/usr/bin/env node
// Moves token values between Figma Variables and design-tokens/tokens.json.
//
//   node scripts/figma-sync.mjs read-code         prints the code that reads Figma
//   node scripts/figma-sync.mjs check <snapshot>  lists mismatches (exit 1 if any)
//   node scripts/figma-sync.mjs pull  <snapshot>  Figma → tokens.json, then builds
//   node scripts/figma-sync.mjs push  <snapshot>  prints the code that updates Figma,
//                                                 creating variables it doesn't have yet
//
// Figma's REST API for variables is Enterprise-only, so Claude runs the printed
// code through the Figma MCP server and saves what it returns as the snapshot.
// Every comparison and edit is done by this script, not by an LLM.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tokensPath = join(root, 'design-tokens/tokens.json');
const baselinePath = join(root, 'design-tokens/build/figma-baseline.json');
const build = () => execFileSync('node', [join(root, 'scripts/build-tokens.mjs')]);

// Values are keyed "Primitives|color/brand/600|Value". Aliases read
// "@color/brand/600"; transparent colors "#0e334d/0.12".
//
// The printed code carries a fingerprint of every value in code, so Figma sends
// back only what differs, plus the fingerprints it never saw (missing or changed). Nobody, Claude included, retypes the whole token set.
const fingerprint = s => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h.toString(36).slice(-4); };
const readCode = known => `const known = new Set('${known.join(' ')}'.split(' '));
const fingerprint = ${fingerprint};
const collections = await figma.variables.getLocalVariableCollectionsAsync();
const variables = await figma.variables.getLocalVariablesAsync();
const byId = Object.fromEntries(variables.map(v => [v.id, v]));
const hex = n => Math.round(n * 255).toString(16).padStart(2, '0');
const show = v => v?.type === 'VARIABLE_ALIAS' ? '@' + byId[v.id]?.name
  : typeof v === 'object' ? '#' + hex(v.r) + hex(v.g) + hex(v.b) + ((v.a ?? 1) < 1 ? '/' + v.a.toFixed(2) : '') : v;
const result = { count: 0, changed: {}, unseen: [] }, seen = new Set();
for (const c of collections) if (['Primitives', 'Semantic'].includes(c.name))
  for (const id of c.variableIds) for (const m of c.modes) {
    const key = [c.name, byId[id].name, m.name].join('|'), value = show(byId[id].valuesByMode[m.modeId]);
    result.count++;
    const print = fingerprint(key + '=' + value);
    if (known.has(print)) seen.add(print); else result.changed[key] = value;
  }
result.unseen = [...known].filter(print => !seen.has(print));
return result;`;

const hex = n => Math.round(n * 255).toString(16).padStart(2, '0');
const show = v => typeof v !== 'object' ? v : v.alias ? '@' + v.alias
  : '#' + hex(v.r) + hex(v.g) + hex(v.b) + (v.a < 1 ? '/' + v.a.toFixed(2) : '');

function fromCode() {
  build();
  const manifest = JSON.parse(readFileSync(join(root, 'design-tokens/build/figma-variables.json'), 'utf8'));
  const flat = {};
  for (const c of manifest.collections) for (const v of c.variables) for (const m of c.modes)
    flat[[c.name, v.name, m].join('|')] = { text: show(v.values[m]), raw: v.values[m] };
  return flat;
}

function diff(figma) {
  const code = fromCode();
  return [...new Set([...Object.keys(code), ...Object.keys(figma)])]
    .filter(k => code[k]?.text !== figma[k])
    .map(key => ({ key, code: code[key]?.text, raw: code[key]?.raw, figma: figma[key] }));
}
// The sync visual (docs/token-sync-visual.html) reads the last result from
// this file. It's a script, not JSON, because a page opened from disk can't fetch.
const groupOf = key => {
  const [collection, name] = key.split('|');
  if (collection === 'Semantic') return { color: 'Semantic', popover: 'Popover', widget: 'Widget', 'full-color': 'Full Color', ring: 'Rings', 'ring-full-color': 'Rings', windows: 'Windows' }[name.split('/')[0]];
  return { color: 'Colors', alpha: 'Transparent', space: 'Spacing', radius: 'Radius' }[name.split('/')[0]];
};
function record(direction, changes, needsPush = []) {
  const totals = {};
  for (const key of Object.keys(fromCode())) {
    const g = groupOf(key), name = key.split('|')[1];
    (totals[g] ??= new Set()).add(name);
  }
  const item = d => ({ group: groupOf(d.key), name: d.key.split('|')[1], mode: d.key.split('|')[2], from: d.code ?? null, to: d.figma ?? null });
  const event = { at: Date.now(), direction, changes: changes.map(item), needsPush: needsPush.map(item),
                  totals: Object.fromEntries(Object.entries(totals).map(([g, s]) => [g, s.size])) };
  writeFileSync(join(root, 'design-tokens/build/sync-event.js'), `window.SYNC_EVENT = ${JSON.stringify(event)};\n`);
}
const line = d => `  ${d.key.split('|').slice(1).join(' · ')}: Figma ${d.figma ?? '(missing)'} / code ${d.code ?? '(missing)'}`;

// Start and end of the value at `path`, so an edit changes only that value and
// keeps the file's hand-aligned formatting.
function locate(text, path) {
  let i = 0;
  const ws = () => { while (/\s/.test(text[i])) i++; };
  const string = () => { const s = i++; while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1; i++; return JSON.parse(text.slice(s, i)); };
  const value = here => {
    ws();
    const start = i;
    let found = null;
    if (text[i] === '{' || text[i] === '[') {
      const object = text[i] === '{', close = object ? '}' : ']';
      i++; ws();
      for (let n = 0; text[i] !== close; n++) {
        let key = String(n);
        if (object) { key = string(); ws(); i++; }
        found = value([...here, key]) ?? found;
        ws(); if (text[i] === ',') i++; ws();
      }
      i++;
    } else if (text[i] === '"') string();
    else while (/[^\s,}\]]/.test(text[i])) i++;
    return here.join('\0') === path.join('\0') ? [start, i] : found;
  };
  return value([]);
}

// Where a Figma value lives in tokens.json, or null if it can't be pulled.
function target({ key, figma }) {
  const [collection, name, mode] = key.split('|');
  const [group, ...rest] = name.split('/');
  if (figma === undefined) return null;
  if (collection === 'Primitives') {
    if (group === 'color' && /^#[0-9a-f]{6}$/.test(figma))
      return { path: ['primitive', 'color', ...rest, '$value'], value: figma.toUpperCase() };
    if ((group === 'space' || group === 'radius') && typeof figma === 'number')
      return { path: ['primitive', group, ...rest, '$value'], value: figma };
    return null;
  }
  if (typeof figma !== 'string') return null;
  const path = ['semantic', group, ...rest, '$value', mode.toLowerCase()];
  if (figma.startsWith('@')) return { path, value: `{primitive.${figma.slice(1).replaceAll('/', '.')}}` };
  const [color, alpha] = figma.split('/');
  const channels = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  return { path, value: alpha ? `rgba(${channels.join(',')},${alpha})` : color.toUpperCase() };
}

const [command, snapshotPath] = process.argv.slice(2);
if (command === 'read-code') {
  // Remember what code held at read time: a pull changes tokens.json, and Figma's
  // unreported values still match this, not the new file.
  const baseline = Object.fromEntries(Object.entries(fromCode()).map(([k, v]) => [k, v.text]));
  writeFileSync(baselinePath, JSON.stringify(baseline));
  const known = Object.entries(baseline).map(([k, v]) => fingerprint(`${k}=${v}`));
  if (new Set(known).size !== known.length) throw new Error('Two values share a fingerprint; use more characters in fingerprint().');
  console.log(readCode(known));
  process.exit();
}
if (!['check', 'pull', 'push'].includes(command) || !snapshotPath) {
  console.error('Usage: figma-sync.mjs read-code | check <snapshot> | pull <snapshot> | push <snapshot>');
  process.exit(2);
}
const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
const unseen = new Set(snapshot.unseen);
const figma = { ...Object.fromEntries(Object.entries(JSON.parse(readFileSync(baselinePath, 'utf8')))
  .filter(([k, v]) => !unseen.has(fingerprint(`${k}=${v}`)))), ...snapshot.changed };
if (Object.keys(figma).length !== snapshot.count) {
  console.error(`Figma has ${snapshot.count} values but ${Object.keys(figma).length} were expected. The snapshot is incomplete, or tokens.json was built since read-code; read Figma again.`);
  process.exit(1);
}
const changes = diff(figma);

if (command === 'check') {
  console.log(changes.length ? `${changes.length} mismatch(es):\n${changes.map(line).join('\n')}`
                             : `In sync: ${Object.keys(figma).length} values match.`);
  process.exitCode = changes.length ? 1 : 0;
  record('check', changes);
}

if (command === 'pull') {
  let text = readFileSync(tokensPath, 'utf8');
  for (const change of changes) {
    const to = target(change);
    const span = to && locate(text, to.path);
    if (!span) continue;
    text = text.slice(0, span[0]) + JSON.stringify(to.value) + text.slice(span[1]);
    console.log(`tokens.json  ${to.path.filter(p => p !== '$value').join('.')}: ${change.code} → ${change.figma}`);
  }
  writeFileSync(tokensPath, text);
  const left = diff(figma); // also rebuilds Swift, CSS and the guide
  console.log('Built Swift, CSS and the HTML guide.');
  // Transparent colors are calculated from their base color in code, so they
  // catch up in Figma with a push.
  if (left.length) console.log(`Still different, run push to update Figma:\n${left.map(line).join('\n')}`);
  record('pull', changes.filter(c => !left.some(l => l.key === c.key)), left);
}

if (command === 'push') {
  // Never delete: a variable only Figma has may be in use there.
  const extra = changes.filter(d => d.code === undefined);
  if (extra.length) {
    console.error(`Only in Figma. Remove or rename these there, or add them to tokens.json, first:\n${extra.map(line).join('\n')}`);
    process.exit(1);
  }
  record('push', changes);
  const manifest = JSON.parse(readFileSync(join(root, 'design-tokens/build/figma-variables.json'), 'utf8'));
  const create = manifest.collections.flatMap(c => c.variables
    .filter(v => c.modes.every(m => figma[[c.name, v.name, m].join('|')] === undefined))
    .map(v => [c.name, v.name, v.type, v.scopes.join(), v.description, v.codeSyntax]));
  const updates = changes.map(d => [...d.key.split('|'), d.code]);
  console.log(`const create = ${JSON.stringify(create)};
const updates = ${JSON.stringify(updates)};
const collections = await figma.variables.getLocalVariableCollectionsAsync();
const variables = await figma.variables.getLocalVariablesAsync();
const collection = name => collections.find(c => c.name === name);
const find = (c, name) => variables.find(v => v.variableCollectionId === c.id && v.name === name);
const channel = (hex, i) => parseInt(hex.slice(i, i + 2), 16) / 255;
const parse = value => {
  if (typeof value !== 'string') return value;
  if (value[0] === '@') return figma.variables.createVariableAlias(find(collection('Primitives'), value.slice(1)));
  const [hex, alpha] = value.split('/');
  return { r: channel(hex, 1), g: channel(hex, 3), b: channel(hex, 5), a: alpha ? Number(alpha) : 1 };
};
const createdVariableIds = [];
for (const [c, name, type, scopes, description, codeSyntax] of create) {
  if (find(collection(c), name)) continue;
  const v = figma.variables.createVariable(name, collection(c), type);
  v.scopes = scopes ? scopes.split(',') : [];
  v.description = description;
  for (const [platform, syntax] of Object.entries(codeSyntax)) v.setVariableCodeSyntax(platform, syntax);
  variables.push(v);
  createdVariableIds.push(v.id);
}
for (const [c, name, mode, value] of updates)
  find(collection(c), name).setValueForMode(collection(c).modes.find(m => m.name === mode).modeId, parse(value));
return { createdVariableIds, valuesSet: updates.length };`);
}
