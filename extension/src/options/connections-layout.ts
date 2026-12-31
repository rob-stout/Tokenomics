/**
 * Settings › AI Connections layout (pure, unit-tested): which rows go in
 * "In your popup" (shown, in tab order) and which in "More services" (off,
 * grouped by kind), and what each row's second line says.
 *
 * With Group by company on, a company with two usage pools is one row
 * ("ChatGPT & Codex", "Gemini", "Grok"), matching its one popup tab; its
 * page lists the pools. Off, every pool is its own row.
 */

import { applyIncomingOrder } from '../provider-order';
import { macRequirement } from '../requirements';
import type { ProviderId } from '../types';
import type { ProviderDiagnostics } from '../diagnostics-report';
import { providerStatusLine, type RowAccess } from './options-logic';
import { siteFor } from '../popup/popup-logic';

export type CompanyKey = 'openai' | 'google' | 'xai';

export interface Company {
  key: CompanyKey;
  /** Product names, not the company: people know ChatGPT, not OpenAI. */
  title: string;
  /** The pool read in the browser first, then the one read by the Mac app. */
  pools: readonly [ProviderId, ProviderId];
  /** Whose icon the row shows. */
  icon: ProviderId;
}

export const COMPANIES: readonly Company[] = [
  { key: 'openai', title: 'ChatGPT & Codex', pools: ['chatgpt', 'codex'], icon: 'chatgpt' },
  { key: 'google', title: 'Gemini', pools: ['geminiConsumer', 'gemini'], icon: 'geminiConsumer' },
  { key: 'xai', title: 'Grok', pools: ['grok', 'grokBot'], icon: 'grok' },
];

export function companyByKey(key: string): Company | undefined {
  return COMPANIES.find((c) => c.key === key);
}

function companyOf(id: ProviderId): Company | undefined {
  return COMPANIES.find((c) => c.pools.includes(id));
}

/** A pool's name inside its company's status line ("Codex needs the Mac app"). */
export const POOL_SHORT_NAME: Partial<Record<ProviderId, string>> = {
  chatgpt: 'ChatGPT',
  codex: 'Codex',
  geminiConsumer: 'Gemini',
  gemini: 'Gemini CLI',
  grok: 'Grok',
  grokBot: 'Grok Bot',
};

/** One row: a single pool, or a company's pools together. */
export type ConnItem = { kind: 'pool'; key: string; id: ProviderId } | { kind: 'company'; key: string; company: Company };

export function itemIds(item: ConnItem): ProviderId[] {
  return item.kind === 'pool' ? [item.id] : [...item.company.pools];
}

/** The items of the full order: with grouping, a company's pools are one item at its first pool's place. */
export function orderItems(order: readonly ProviderId[], grouped: boolean): ConnItem[] {
  const items: ConnItem[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    const company = grouped ? companyOf(id) : undefined;
    if (company) {
      if (seen.has(company.key)) continue;
      seen.add(company.key);
      items.push({ kind: 'company', key: company.key, company });
    } else {
      items.push({ kind: 'pool', key: id, id });
    }
  }
  return items;
}

// ── Kinds (More services) ────────────────────────────────────────

export interface Kind {
  label: string;
  ids: readonly ProviderId[];
}

export const KINDS: readonly Kind[] = [
  { label: 'Chat', ids: ['claude', 'chatgpt', 'geminiConsumer'] },
  { label: 'Coding tools', ids: ['codex', 'gemini', 'copilot', 'cursor'] },
  { label: 'Image & video', ids: ['midjourney', 'leonardo'] },
  { label: 'Music & voice', ids: ['elevenlabs', 'suno', 'udio'] },
  { label: 'Search & assistants', ids: ['grok', 'grokBot', 'perplexity'] },
];

/** A company row sits with its first (browser) pool's kind. */
function kindOf(item: ConnItem): string {
  const id = itemIds(item)[0];
  return KINDS.find((k) => id !== undefined && k.ids.includes(id))?.label ?? 'Other';
}

export interface ConnectionsLayout {
  /** Shown services, in tab order. */
  inPopup: ConnItem[];
  /** Off services by kind, kinds in KINDS order, each in tab order; empty kinds left out. */
  more: { label: string; items: ConnItem[] }[];
}

/**
 * A company counts as shown while either pool is: its row's switch turns both
 * off, and its page can drop just one. Off items keep their slot in the order,
 * so turning one back on puts it where it was.
 */
export function layoutConnections(
  order: readonly ProviderId[],
  isShown: (id: ProviderId) => boolean,
  grouped: boolean,
): ConnectionsLayout {
  const items = orderItems(order, grouped);
  const shown = (item: ConnItem) => itemIds(item).some(isShown);
  const inPopup = items.filter(shown);
  const off = items.filter((i) => !shown(i));
  const more: ConnectionsLayout['more'] = [];
  for (const label of [...KINDS.map((k) => k.label), 'Other']) {
    const inKind = off.filter((i) => kindOf(i) === label);
    if (inKind.length > 0) more.push({ label, items: inKind });
  }
  return { inPopup, more };
}

/**
 * The full order after the shown items were reordered: their ids, in item
 * order, refill the slots shown ids held; off ids keep their exact slots.
 */
export function orderFromItems(items: readonly ConnItem[], fullOrder: readonly ProviderId[]): ProviderId[] {
  // A company's pools keep the order they had (the popup shows them in it).
  const ids = items.flatMap((i) => [...itemIds(i)].sort((a, b) => fullOrder.indexOf(a) - fullOrder.indexOf(b)));
  return applyIncomingOrder(ids, fullOrder) as ProviderId[];
}

// ── Second lines ─────────────────────────────────────────────────

export type Source = 'browser' | 'mac';

export interface RowStatus {
  text: string;
  sources: Source[];
  /** Something to do (a requirement, a sign-in): brighter text. */
  attention: boolean;
}

export function sourceOf(p: Pick<ProviderDiagnostics, 'readBy'>): Source {
  return p.readBy === 'mac-app' ? 'mac' : 'browser';
}

/** True when this pool needs the Mac app, which isn't connected, before it can be read. */
export function needsMacApp(p: ProviderDiagnostics): boolean {
  return p.readBy === 'mac-app' && !p.hasReading && p.macAppConnected === false && macRequirement(p.id) !== null;
}

/**
 * What a pool needs before it can be read, shown in place of its switch: a
 * switch means "this works, choose whether to see it"; no switch means "this
 * can't work yet, and here's the fix". Null once it can be read.
 */
export type RowFix = { kind: 'allow' } | { kind: 'link'; label: string; href: string };

export function rowFix(p: ProviderDiagnostics, access: RowAccess): RowFix | null {
  if (access === 'missing') return { kind: 'allow' };
  const need = needsMacApp(p) ? macRequirement(p.id) : null;
  const first = need?.links[0];
  if (first) return { kind: 'link', label: first.label, href: first.href };
  if (p.signedOut && !p.hasReading) {
    const site = siteFor(p.id);
    if (site) return { kind: 'link', label: 'Sign in', href: site.url };
  }
  return null;
}

function needsAttention(p: ProviderDiagnostics): boolean {
  return needsMacApp(p) || (p.signedOut && !p.hasReading);
}

/** A single pool's row: where it's read, and its status line. */
export function poolStatus(p: ProviderDiagnostics, statusLine: string = providerStatusLine(p)): RowStatus {
  return { text: statusLine, sources: [sourceOf(p)], attention: needsAttention(p) };
}

/**
 * A company row: the pool that needs something, by name, with only its icon
 * ("Codex needs the Mac app"); else how many shown pools are read.
 */
export function companyStatus(company: Company, facts: Partial<Record<ProviderId, ProviderDiagnostics>>, isShown: (id: ProviderId) => boolean): RowStatus {
  // An off company (both pools off, in More services) still says how its pools are doing.
  const counted = company.pools.some(isShown) ? company.pools.filter(isShown) : [...company.pools];
  const pools = counted.map((id) => facts[id]).filter((p): p is ProviderDiagnostics => p !== undefined);
  const sources = company.pools.map((id) => (facts[id] ? sourceOf(facts[id] as ProviderDiagnostics) : id === company.pools[0] ? 'browser' : 'mac'));
  const short = (p: ProviderDiagnostics) => POOL_SHORT_NAME[p.id] ?? p.name;
  const needy = pools.find(needsMacApp);
  if (needy) {
    const phrase = macRequirement(needy.id)?.phrase ?? 'Needs the Mac app';
    return { text: `${short(needy)} ${phrase.charAt(0).toLowerCase()}${phrase.slice(1)}`, sources: [sourceOf(needy)], attention: true };
  }
  const signedOut = pools.find((p) => p.signedOut && !p.hasReading);
  if (signedOut) return { text: `${short(signedOut)}: not signed in`, sources: [sourceOf(signedOut)], attention: true };
  const unread = pools.find((p) => !p.hasReading);
  if (unread) return { text: `${short(unread)}: ${providerStatusLine(unread).replace(/^./, (c) => c.toLowerCase())}`, sources: [sourceOf(unread)], attention: false };
  if (pools.length === 0) return { text: 'Not read yet', sources, attention: false };
  if (pools.length === 1) {
    const only = pools[0] as ProviderDiagnostics;
    return { text: `${short(only)} only · ${providerStatusLine(only).replace(/^./, (c) => c.toLowerCase())}`, sources: [sourceOf(only)], attention: false };
  }
  return { text: `${pools.length} connected`, sources, attention: false };
}
