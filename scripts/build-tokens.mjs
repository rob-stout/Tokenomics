#!/usr/bin/env node
// Builds every platform's tokens from design-tokens/tokens.json (the only file
// you edit). Run from anywhere:  node scripts/build-tokens.mjs
//
//   Tokenomics/Views/DesignSystem/Tokens+Generated.swift  app + widgets + Safari
//   docs/brand/tokens.css                                  design guide (v4)
//   design-tokens/build/figma-variables.json               Figma Variables sync
//   windows/ui/src/tokens.css                              Windows app
//   windows/src/Core/RingColors.g.cs                       Windows taskbar rings
//   extension/src/popup/colors.generated.css               extension popup
//
// Figma: scripts/figma-sync.mjs compares and moves values both ways.
//
// Naming is one rule everywhere: the JSON name is kebab-case (`text-muted`);
// Swift drops each hyphen and capitalizes the next letter (`textMuted`). The
// group decides the namespace: semantic color → Tokens.Color/DynamicColor,
// space → Tokens.Spacing (s1…), radius → Tokens.Radius.
//
// It also prints a contrast report. It flags text below WCAG AA but never fails
// the build: quiet, low-contrast text is sometimes the right design call.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tokens = JSON.parse(readFileSync(join(root, 'design-tokens/tokens.json'), 'utf8'));
const out = {
  swift: join(root, 'Tokenomics/Views/DesignSystem/Tokens+Generated.swift'),
  css: join(root, 'docs/brand/tokens.css'),
  figma: join(root, 'design-tokens/build/figma-variables.json'),
};

// ── Helpers ──────────────────────────────────────────────────────────────────

const camel = name => name.replace(/-(.)/g, (_, c) => c.toUpperCase());
const entries = group => Object.entries(group).filter(([k]) => !k.startsWith('$'));
const isAlias = v => typeof v === 'string' && v.startsWith('{');
const aliasPath = v => v.slice(1, -1).split('.');
const lookup = path => path.reduce((node, key) => {
  if (!node || !(key in node)) throw new Error(`Unknown token reference {${path.join('.')}}`);
  return node[key];
}, tokens);

// Flat name of a primitive from its path: primitive.color.ink.800 → ink-800,
// primitive.alpha.ink-800-a12 → ink-800-a12, primitive.color.white → white.
const primitiveName = path => path.slice(2).join('-');

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
}
function parseRgba(str) {
  const m = str.match(/rgba?\(([^)]+)\)/);
  if (!m) throw new Error(`Bad color ${str}`);
  const [r, g, b, a = 1] = m[1].split(',').map(Number);
  return { rgb: [r, g, b], alpha: a };
}

/** Resolves any color value to { rgb:[0-255], alpha } following aliases. */
function resolveColor(value) {
  if (isAlias(value)) {
    const token = lookup(aliasPath(value));
    const base = resolveColor(token.$value);
    const alpha = token.$extensions?.alpha;
    return alpha === undefined ? base : { rgb: base.rgb, alpha };
  }
  if (value.startsWith('#')) return { rgb: hexToRgb(value), alpha: 1 };
  return parseRgba(value);
}

// ── Collect tokens ───────────────────────────────────────────────────────────

const primitives = { color: [], alpha: [], space: [], radius: [] };
for (const [family, node] of entries(tokens.primitive.color)) {
  if ('$value' in node) primitives.color.push({ name: family, path: ['primitive', 'color', family], ...node });
  else for (const [step, t] of entries(node))
    primitives.color.push({ name: `${family}-${step}`, path: ['primitive', 'color', family, step], ...t });
}
for (const [name, t] of entries(tokens.primitive.alpha))
  primitives.alpha.push({ name, path: ['primitive', 'alpha', name], ...t });
for (const [name, t] of entries(tokens.primitive.space)) primitives.space.push({ name, ...t });
for (const [name, t] of entries(tokens.primitive.radius)) primitives.radius.push({ name, ...t });

const semantic = {};
for (const group of ['color', 'popover', 'widget', 'windows', 'full-color', 'ring', 'ring-full-color'])
  semantic[group] = entries(tokens.semantic[group]).map(([name, t]) => ({ name, ...t }));

const modes = ['light', 'dark'];

// ── Swift ────────────────────────────────────────────────────────────────────

const swiftNum = n => Number.isInteger(n) ? `${n}` : `${n}`;
const docComment = (t, indent) => t.$description ? `${indent}/// ${t.$description}\n` : '';
const swiftRef = value => {
  const path = aliasPath(value);
  return camel(primitiveName(path));
};
const swiftHex = hex => {
  const [r, g, b] = hexToRgb(hex);
  return `SwiftUI.Color(red: ${r}/255, green: ${g}/255, blue: ${b}/255)`;
};
const swiftRgba = value => {
  const { rgb: [r, g, b], alpha } = resolveColor(value);
  return `SwiftUI.Color(.sRGB, red: ${r}/255, green: ${g}/255, blue: ${b}/255, opacity: ${alpha})`;
};

const swiftDynamic = t => `DynamicColor.dynamic(light: ${swiftValue(t.$value.light)}, dark: ${swiftValue(t.$value.dark)})`;
const swiftValue = value => isAlias(value) ? `Color.${swiftRef(value)}` : swiftRgba(value);

let swift = `// GENERATED by scripts/build-tokens.mjs from design-tokens/tokens.json.
// Do not edit by hand: change tokens.json and re-run the script.
//
// Primitives (Tokens.Color.ink800, .brand600 …) are raw values. Views should use
// the semantic layer: Tokens.Color.text(scheme) / Tokens.DynamicColor.text for
// branded surfaces, Tokens.Popover.* on the popover's material, Tokens.Widget.*
// in widgets.
import SwiftUI
#if canImport(AppKit)
import AppKit
#endif

enum Tokens {}

extension Tokens {

    // MARK: - Color

    enum Color {
        // ─── Primitives ───
`;
for (const t of primitives.color)
  swift += docComment(t, '        ') + `        static let ${camel(t.name)} = ${swiftHex(t.$value)} // ${t.$value}\n`;
swift += `\n        // ─── Transparent primitives ───\n`;
for (const t of primitives.alpha)
  swift += `        static let ${camel(t.name)} = ${swiftRef(t.$value)}.opacity(${t.$extensions.alpha})\n`;
swift += `
        // ─── Semantic: pass the view's color scheme ───
        //   @Environment(\\.colorScheme) var scheme
        //   .foregroundStyle(Tokens.Color.text(scheme))
`;
for (const t of semantic.color)
  swift += docComment(t, '        ') +
    `        static func ${camel(t.name)}(_ scheme: ColorScheme) -> SwiftUI.Color { scheme == .dark ? ${swiftRef(t.$value.dark)} : ${swiftRef(t.$value.light)} }\n`;
swift += `    }

    // MARK: - DynamicColor
    //
    // The same semantic colors, resolved at draw time, so no colorScheme
    // plumbing is needed. macOS only.

    enum DynamicColor {
`;
for (const t of semantic.color)
  swift += `        static let ${camel(t.name)} = dynamic(light: Color.${swiftRef(t.$value.light)}, dark: Color.${swiftRef(t.$value.dark)})\n`;
swift += `
        fileprivate static func dynamic(light: SwiftUI.Color, dark: SwiftUI.Color) -> SwiftUI.Color {
            #if canImport(AppKit)
            return SwiftUI.Color(nsColor: NSColor(name: nil) { appearance in
                let isDark = appearance.bestMatch(from: [.darkAqua, .vibrantDark]) != nil
                return NSColor(isDark ? dark : light)
            })
            #else
            return light
            #endif
        }
    }

    // MARK: - Popover
    //
    // ${tokens.semantic.popover.$description}

    enum Popover {
`;
const fullColor = Object.fromEntries(semantic['full-color'].map(t => [t.name, t]));
for (const t of semantic.popover) {
  const sys = t.$extensions?.system;
  const line = !sys
    ? `static let ${camel(t.name)} = ${t.name in fullColor ? `ColorModeStyle(transparent: ${swiftDynamic(t)}, fullColor: FullColor.${camel(t.name)})` : swiftDynamic(t)}`
    : t.$extensions.opacity !== undefined
    ? `static let ${camel(t.name)} = SwiftUI.Color.${sys}.opacity(${t.$extensions.opacity})`
    : `static let ${camel(t.name)} = ColorModeTextStyle(transparent: .${sys}, fullColor: FullColor.${camel(t.name)})`;
  swift += docComment(t, '        ') + `        ${line}\n`;
}
swift += `    }

    // MARK: - Full Color
    //
    // ${tokens.semantic['full-color'].$description}

    enum FullColor {
${semantic['full-color'].filter(t => t.name !== 'surface-acrylic').map(t => `        static let ${camel(t.name)} = ${swiftDynamic(t)}`).join('\n')}
    }

    // MARK: - Ring
    //
    // ${tokens.semantic.ring.$description}

    struct RingPalette: Sendable {
${semantic.ring.map(t => `        let ${camel(t.name)}: SwiftUI.Color`).join('\n')}
    }

    enum Ring {
${[['light', 'ring', 'light'], ['dark', 'ring', 'dark'], ['fullColorLight', 'ring-full-color', 'light'], ['fullColorDark', 'ring-full-color', 'dark']].map(([name, group, mode]) =>
  `        static let ${name} = RingPalette(${semantic[group].map(t => `${camel(t.name)}: ${swiftValue(t.$value[mode])}`).join(', ')})`).join('\n')}
    }

    // MARK: - Widget
    //
    // ${tokens.semantic.widget.$description}

    enum Widget {
        struct Palette: Sendable {
`;
for (const t of semantic.widget) swift += docComment(t, '            ') + `            let ${camel(t.name)}: SwiftUI.Color\n`;
swift += `        }\n`;
for (const mode of modes) {
  swift += `\n        static let ${mode} = Palette(\n`;
  swift += semantic.widget.map(t => `            ${camel(t.name)}: Color.${swiftRef(t.$value[mode])}`).join(',\n');
  swift += `\n        )\n`;
}
swift += `    }

    // MARK: - Spacing (${tokens.primitive.space.$description})

    enum Spacing {
`;
for (const t of primitives.space) swift += `        static let s${t.name}: CGFloat = ${swiftNum(t.$value)}\n`;
swift += `    }

    // MARK: - Radius

    enum Radius {
`;
for (const t of primitives.radius)
  swift += `        static let ${camel(t.name)}: CGFloat = ${swiftNum(t.$value)}${t.$description ? ` // ${t.$description}` : ''}\n`;
swift += `    }
}
`;

// ── CSS ──────────────────────────────────────────────────────────────────────

const cssColor = ({ rgb, alpha }) =>
  alpha === 1 ? '#' + rgb.map(c => c.toString(16).padStart(2, '0')).join('').toUpperCase()
              : `rgba(${rgb.join(',')},${alpha})`;
const cssRef = value => isAlias(value) ? `var(--${primitiveName(aliasPath(value))})` : value;

let css = `/* GENERATED by scripts/build-tokens.mjs from design-tokens/tokens.json.
   Do not edit by hand. Light values live on :root, dark overrides on
   [data-theme="dark"]. */

:root {
  /* Primitives */
`;
for (const t of primitives.color) css += `  --${t.name}: ${t.$value};\n`;
css += `\n  /* Transparent primitives */\n`;
for (const t of primitives.alpha) css += `  --${t.name}: ${cssColor(resolveColor(`{${t.path.join('.')}}`))};\n`;
css += `\n  /* Spacing */\n`;
for (const t of primitives.space) css += `  --s-${t.name}: ${t.$value}px;\n`;
css += `\n  /* Radius */\n`;
for (const t of primitives.radius) css += `  --r-${t.name}: ${t.$value}px;\n`;
const cssSemantic = mode => {
  let s = '';
  for (const t of semantic.color) s += `  --${t.name}: ${cssRef(t.$value[mode])};\n`;
  for (const t of semantic.popover) s += `  --popover-${t.name}: ${t.$value[mode]};\n`;
  for (const group of ['full-color', 'ring', 'ring-full-color'])
    for (const t of semantic[group]) s += `  --${group}-${t.name}: ${cssRef(t.$value[mode])};\n`;
  return s;
};
css += `\n  /* Semantic (light) */\n` + cssSemantic('light');
css += `\n  /* Widgets keep their own theme, so both palettes are always available */\n`;
for (const mode of modes)
  for (const t of semantic.widget) css += `  --widget-${mode}-${t.name}: ${cssRef(t.$value[mode])};\n`;
for (const mode of modes)
  css += `  --widget-${mode}: linear-gradient(135deg, var(--widget-${mode}-bg-start) 0%, var(--widget-${mode}-bg-end) 100%);\n`;
css += `}

[data-theme="dark"] {
  /* Semantic (dark) */
${cssSemantic('dark')}}
`;

// The Windows app gets the same file plus its own panel colors.
const windowsColors = (mode, group = 'windows') => semantic[group].map(t => `  --win-${t.name}: ${cssRef(t.$value[mode])};\n`).join('');
const windowsCss = css + `
/* Windows panel (light, then dark) */
:root {
${windowsColors('light')}}

[data-theme="dark"] {
${windowsColors('dark')}}

/* Windows panel in Full Color */
[data-color="full"] {
${windowsColors('light', 'full-color')}}

[data-theme="dark"][data-color="full"] {
${windowsColors('dark', 'full-color')}}
`;

// The taskbar rings are drawn in C#.
const csharpPaint = value => {
  const { rgb, alpha } = resolveColor(value);
  return `new(0x${rgb.map(c => c.toString(16).padStart(2, '0')).join('').toUpperCase()}${alpha < 1 ? `, ${alpha}` : ''})`;
};
const csharpRings = (group, mode) => `new(${semantic[group].map(t => `${camel(t.name).replace(/^./, c => c.toUpperCase())}: ${csharpPaint(t.$value[mode])}`).join(', ')})`;
const csharp = `// GENERATED by scripts/build-tokens.mjs from design-tokens/tokens.json. Do not edit.
namespace Tokenomics.Core;

public sealed partial record RingColors
{
    /// Settings › Color: Transparent matches the icons beside it, Full Color is the widgets' palette.
    public static RingColors For(bool darkTaskbar, bool fullColor) => (darkTaskbar, fullColor) switch
    {
        (false, false) => ${csharpRings('ring', 'light')},
        (true, false) => ${csharpRings('ring', 'dark')},
        (false, true) => ${csharpRings('ring-full-color', 'light')},
        (true, true) => ${csharpRings('ring-full-color', 'dark')},
    };
}
`;

// The extension popup already is the widget palette. Neutral gives it the greys the
// apps use for Transparent, on a solid background: a browser popup can't be see-through.
const plain = value => cssColor(resolveColor(value));
const named = group => Object.fromEntries(semantic[group].map(t => [t.name, t.$value]));
const [widgetValues, windowsValues] = [named('widget'), named('windows')];
const popupBrand = mode => Object.entries({
  fg: 'bar-short', 'fg-long': 'bar-long', bar: 'bar-short', 'bar-long': 'bar-long', label: 'label', track: 'bar-track', pace: 'pace-dot',
}).map(([name, token]) => `  --widget-${name}: ${plain(widgetValues[token][mode])};\n`).join('');
const popupNeutral = mode => Object.entries({
  bg: 'surface', fg: 'text-muted', 'fg-long': 'text-muted', bar: 'bar-fill', 'bar-long': 'bar-fill', label: 'text-muted', track: 'bar-track',
  pace: 'pace-dot', divider: 'separator', hover: 'card', surface: 'tab-selected', name: 'text',
}).map(([name, token]) => `  --widget-${name}: ${plain(windowsValues[token][mode])};\n`).join('');
const extensionCss = `/* GENERATED by scripts/build-tokens.mjs from design-tokens/tokens.json. Do not edit. */

:root {
${popupBrand('light')}}

[data-theme='dark'] {
${popupBrand('dark')}}

/* Settings › Color › Neutral */
:root[data-color='neutral'] {
${popupNeutral('light')}}

:root[data-theme='dark'][data-color='neutral'] {
${popupNeutral('dark')}}
`;

// ── Figma manifest ───────────────────────────────────────────────────────────
// Two collections. Primitives have one mode and are hidden from Figma's pickers
// (scopes: []) so designers reach for semantic tokens. Semantic variables alias
// primitives in Light and Dark modes; popover tokens hold literal values because
// they stand in for macOS system colors.

const figmaColor = c => ({ r: c.rgb[0] / 255, g: c.rgb[1] / 255, b: c.rgb[2] / 255, a: c.alpha });
const figmaPrimitive = path => path[1] === 'alpha' ? `alpha/${path[2]}` : `color/${path.slice(2).join('/')}`;
const figmaValue = value => isAlias(value) ? { alias: figmaPrimitive(aliasPath(value)) } : figmaColor(resolveColor(value));
const colorScopes = name =>
  name.startsWith('text') || ['label'].includes(name) ? ['TEXT_FILL', 'SHAPE_FILL'] :
  name.startsWith('border') ? ['STROKE_COLOR'] :
  ['FRAME_FILL', 'SHAPE_FILL', 'STROKE_COLOR'];

const swiftName = (group, name) => name === 'surface-acrylic' ? undefined : ({ 'full-color': 'Tokens.FullColor', ring: 'Tokens.Ring.light', 'ring-full-color': 'Tokens.Ring.fullColorLight' })[group]?.concat(`.${camel(name)}`);
const figma = {
  generatedFrom: 'design-tokens/tokens.json',
  collections: [
    { name: 'Primitives', modes: ['Value'], variables: [
      ...primitives.color.map(t => ({
        name: figmaPrimitive(t.path), type: 'COLOR', scopes: [], description: t.$description ?? '',
        values: { Value: figmaColor(resolveColor(t.$value)) },
        codeSyntax: { WEB: `var(--${t.name})`, iOS: `Tokens.Color.${camel(t.name)}` },
      })),
      ...primitives.alpha.map(t => ({
        name: figmaPrimitive(t.path), type: 'COLOR', scopes: [],
        description: `${primitiveName(aliasPath(t.$value))} at ${Math.round(t.$extensions.alpha * 100)}% opacity`,
        values: { Value: figmaColor(resolveColor(`{${t.path.join('.')}}`)) },
        codeSyntax: { WEB: `var(--${t.name})`, iOS: `Tokens.Color.${camel(t.name)}` },
      })),
      ...primitives.space.map(t => ({
        name: `space/${t.name}`, type: 'FLOAT', scopes: ['GAP', 'WIDTH_HEIGHT'], description: '',
        values: { Value: t.$value }, codeSyntax: { WEB: `var(--s-${t.name})`, iOS: `Tokens.Spacing.s${t.name}` },
      })),
      ...primitives.radius.map(t => ({
        name: `radius/${t.name}`, type: 'FLOAT', scopes: ['CORNER_RADIUS'], description: t.$description ?? '',
        values: { Value: t.$value }, codeSyntax: { WEB: `var(--r-${t.name})`, iOS: `Tokens.Radius.${camel(t.name)}` },
      })),
    ] },
    { name: 'Semantic', modes: ['Light', 'Dark'], variables: [
      ...semantic.color.map(t => ({
        name: `color/${t.name}`, type: 'COLOR', scopes: colorScopes(t.name), description: t.$description ?? '',
        values: { Light: { alias: figmaPrimitive(aliasPath(t.$value.light)) }, Dark: { alias: figmaPrimitive(aliasPath(t.$value.dark)) } },
        codeSyntax: { WEB: `var(--${t.name})`, iOS: `Tokens.DynamicColor.${camel(t.name)}` },
      })),
      ...semantic.popover.map(t => ({
        name: `popover/${t.name}`, type: 'COLOR', scopes: colorScopes(t.name),
        description: `${t.$extensions ? `macOS system ${t.$extensions.system} label${t.$extensions.opacity ? ` at ${t.$extensions.opacity * 100}%` : ''} (approximation). ` : ''}${t.$description ?? ''}`.trim(),
        values: { Light: figmaValue(t.$value.light), Dark: figmaValue(t.$value.dark) },
        codeSyntax: { WEB: `var(--popover-${t.name})`, iOS: `Tokens.Popover.${camel(t.name)}` },
      })),
      ...semantic.widget.map(t => ({
        name: `widget/${t.name}`, type: 'COLOR', scopes: colorScopes(t.name), description: t.$description ?? '',
        values: { Light: { alias: figmaPrimitive(aliasPath(t.$value.light)) }, Dark: { alias: figmaPrimitive(aliasPath(t.$value.dark)) } },
        codeSyntax: { WEB: `var(--widget-light-${t.name}) / var(--widget-dark-${t.name})`, iOS: `Tokens.Widget.light.${camel(t.name)}` },
      })),
      ...['full-color', 'ring', 'ring-full-color', 'windows'].flatMap(group => semantic[group].map(t => ({
        name: `${group}/${t.name}`, type: 'COLOR', scopes: colorScopes(t.name), description: t.$description ?? '',
        values: { Light: figmaValue(t.$value.light), Dark: figmaValue(t.$value.dark) },
        codeSyntax: { WEB: `var(--${group === 'windows' ? 'win' : group}-${t.name})`, ...(swiftName(group, t.name) && { iOS: swiftName(group, t.name) }) },
      }))),
    ] },
  ],
};

// ── Contrast report (flags only) ─────────────────────────────────────────────

const luminance = rgb => {
  const [r, g, b] = rgb.map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const over = (fg, bg) => fg.rgb.map((c, i) => c * fg.alpha + bg.rgb[i] * (1 - fg.alpha));
const ratio = (fg, bg) => {
  const [a, b] = [luminance(over(fg, bg)), luminance(bg.rgb)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
};
const byName = Object.fromEntries(semantic.color.map(t => [t.name, t]));
const report = [];
for (const mode of modes)
  for (const fgName of ['text', 'text-muted', 'text-subtle', 'accent', 'success', 'warning', 'danger'])
    for (const bgName of ['bg', 'surface']) {
      const r = ratio(resolveColor(byName[fgName].$value[mode]), resolveColor(byName[bgName].$value[mode]));
      if (r < 4.5) report.push(`  ${mode.padEnd(5)} ${fgName.padEnd(11)} on ${bgName.padEnd(7)} ${r.toFixed(2)}:1${r < 3 ? '  (below 3:1)' : ''}`);
    }

// ── Guide data ───────────────────────────────────────────────────────────────
// A plain <script> (window.TOKENS) rather than JSON, so the guide can read it
// when opened straight from disk (file:// blocks fetch).

const refName = v => isAlias(v) ? primitiveName(aliasPath(v)) : null;
const modeInfo = v => ({ ref: refName(v), css: cssColor(resolveColor(v)) });
const guide = {
  description: tokens.$description,
  primitive: {
    description: tokens.primitive.$description,
    families: entries(tokens.primitive.color).map(([family, node]) => ({
      family, description: node.$description ?? '',
      steps: '$value' in node
        ? [{ name: family, hex: node.$value, description: node.$description ?? '' }]
        : entries(node).map(([step, t]) => ({ name: `${family}-${step}`, hex: t.$value, description: t.$description ?? '' })),
    })),
    alphaDescription: tokens.primitive.alpha.$description,
    alpha: primitives.alpha.map(t => ({ name: t.name, base: refName(t.$value), alpha: t.$extensions.alpha,
                                         css: cssColor(resolveColor(`{${t.path.join('.')}}`)) })),
    space: primitives.space.map(t => ({ name: `s-${t.name}`, value: t.$value })),
    radius: primitives.radius.map(t => ({ name: `r-${t.name}`, value: t.$value, description: t.$description ?? '' })),
  },
  semantic: Object.fromEntries(['color', 'popover', 'full-color', 'ring', 'ring-full-color', 'windows', 'widget'].map(group => [group, {
    description: tokens.semantic[group].$description ?? '',
    tokens: semantic[group].map(t => ({
      name: t.name, description: t.$description ?? '',
      light: modeInfo(t.$value.light), dark: modeInfo(t.$value.dark),
      swift: group === 'color' ? `Tokens.DynamicColor.${camel(t.name)}`
           : group === 'popover' ? `Tokens.Popover.${camel(t.name)}`
           : group === 'widget' ? `Tokens.Widget.light/dark.${camel(t.name)}` : swiftName(group, t.name)?.replace('light', 'light/dark').replace('Light', 'Light/Dark') ?? 'Windows only',
      system: t.$extensions?.system ?? null,
    })),
  }])),
  contrastFlags: report.map(r => r.trim()),
};
out.windows = join(root, 'windows/ui/src/tokens.css');
out.csharp = join(root, 'windows/src/Core/RingColors.g.cs');
out.extension = join(root, 'extension/src/popup/colors.generated.css');
out.guide = join(root, 'docs/brand/tokens.js');

// ── Write ────────────────────────────────────────────────────────────────────

for (const path of [out.figma, out.windows]) mkdirSync(dirname(path), { recursive: true });
writeFileSync(out.swift, swift);
writeFileSync(out.css, css);
writeFileSync(out.windows, windowsCss);
writeFileSync(out.csharp, csharp);
writeFileSync(out.extension, extensionCss);
writeFileSync(out.figma, JSON.stringify(figma, null, 2) + '\n');
writeFileSync(out.guide, `// GENERATED by scripts/build-tokens.mjs from design-tokens/tokens.json. Do not edit.\nwindow.TOKENS = ${JSON.stringify(guide, null, 2)};\n`);

const count = primitives.color.length + primitives.alpha.length + primitives.space.length + primitives.radius.length;
const semCount = Object.values(semantic).flat().length;
console.log(`Built ${count} primitives and ${semCount} semantic tokens →`);
for (const p of Object.values(out)) console.log(`  ${p.replace(root + '/', '')}`);
console.log(report.length
  ? `\nContrast flags (below WCAG AA 4.5:1; informational, not errors):\n${report.join('\n')}`
  : '\nContrast: every text pair meets WCAG AA.');
