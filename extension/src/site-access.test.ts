import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import manifest from './manifest.json';
import {
  hostOf,
  joinHosts,
  missingOrigins,
  PROVIDER_ORIGINS,
  providersForOrigins,
  SAFARI_BUILD,
  type PermissionsApi,
} from './site-access';
import { WEB_PROVIDERS } from './popup/popup-logic';

/** A permissions stand-in that has granted exactly `granted`. */
function grantedOnly(granted: readonly string[]): PermissionsApi & { asked: string[][] } {
  const asked: string[][] = [];
  return {
    asked,
    async contains({ origins }) {
      asked.push(origins);
      return origins.every((o) => granted.includes(o));
    },
  };
}

test('the per-provider table covers exactly the manifest host_permissions', () => {
  const fromTable = new Set(Object.values(PROVIDER_ORIGINS).flat());
  assert.deepEqual([...fromTable].sort(), [...manifest.host_permissions].sort());
});

test('every web provider knows its sites (none falls through to "nothing to ask for")', () => {
  for (const provider of WEB_PROVIDERS) {
    assert.ok((PROVIDER_ORIGINS[provider] ?? []).length > 0, provider);
  }
});

test('Leonardo and ElevenLabs need their API hosts, not only the page host', () => {
  assert.ok(PROVIDER_ORIGINS.leonardo?.includes('https://api.leonardo.ai/*'));
  assert.ok(PROVIDER_ORIGINS.elevenlabs?.includes('https://api.us.elevenlabs.io/*'));
});

test('missingOrigins: only the hosts not granted, checked one at a time', async () => {
  // The case seen live in Safari: the page host allowed, the API hosts at "Ask".
  const permissions = grantedOnly(['https://app.leonardo.ai/*']);
  assert.deepEqual(await missingOrigins('leonardo', permissions), [
    'https://api.leonardo.ai/*',
    'https://cloud.leonardo.ai/*',
  ]);
  assert.ok(permissions.asked.every((origins) => origins.length === 1));
});

test('missingOrigins: nothing missing when all are granted', async () => {
  const all = Object.values(PROVIDER_ORIGINS).flat();
  assert.deepEqual(await missingOrigins('leonardo', grantedOnly(all)), []);
});

test('missingOrigins: a failing contains() counts as not granted', async () => {
  const failing: PermissionsApi = { contains: async () => Promise.reject(new Error('nope')) };
  assert.deepEqual(await missingOrigins('claude', failing), ['https://claude.ai/*']);
});

test('missingOrigins: providers without sites (Mac-only) never need anything', async () => {
  assert.deepEqual(await missingOrigins('cursor', grantedOnly([])), []);
});

test('providersForOrigins: a grant maps back to the providers that read from it', () => {
  assert.deepEqual(providersForOrigins(['https://api.leonardo.ai/*']), ['leonardo']);
  assert.deepEqual(providersForOrigins(['https://api.us.elevenlabs.io/*', 'https://claude.ai/*']).sort(), [
    'claude',
    'elevenlabs',
  ]);
  assert.deepEqual(providersForOrigins(['https://example.com/*']), []);
  assert.deepEqual(providersForOrigins([]), []);
});

test('hostOf / joinHosts: plain site names for the popup copy', () => {
  assert.equal(hostOf('https://api.leonardo.ai/*'), 'api.leonardo.ai');
  assert.equal(hostOf('https://www.midjourney.com/*'), 'www.midjourney.com');
  assert.equal(joinHosts([]), '');
  assert.equal(joinHosts(['a']), 'a');
  assert.equal(joinHosts(['a', 'b']), 'a and b');
  assert.equal(joinHosts(['a', 'b', 'c']), 'a, b and c');
});

test('the access prompts are off outside the Safari build', () => {
  assert.equal(SAFARI_BUILD, false);
});
