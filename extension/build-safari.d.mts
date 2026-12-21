// Types for build-safari.mjs, so the coffee-gate test can use it.
import type { Plugin } from 'esbuild';
export function safariStubs(): Plugin;
export const SAFARI_FORBIDDEN: readonly { pattern: RegExp; reason: string }[];
export function checkSafariBundle(dir: string): Promise<string[]>;
