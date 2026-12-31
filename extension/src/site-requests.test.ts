import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { checkSiteRequest, isTabReadProvider, SITE_REQUESTS, SiteRequestRefused, TAB_READ_PROVIDERS } from './site-requests';
import { PROVIDER_ORIGINS } from './site-access';

const ORG = '0f3c8a1e-1234-4abc-9def-0123456789ab';

test('every reader request on the list passes, with its headers and body', () => {
  const ok = [
    ['claude', 'https://claude.ai/api/organizations', {}],
    ['claude', `https://claude.ai/api/organizations/${ORG}/usage`, { credentials: 'include' as const }],
    ['chatgpt', 'https://chatgpt.com/api/auth/session', {}],
    ['chatgpt', 'https://chatgpt.com/backend-api/wham/usage', { headers: { Authorization: 'Bearer x' } }],
    [
      'chatgpt',
      'https://chatgpt.com/backend-api/conversation/init',
      { method: 'POST', headers: { Authorization: 'Bearer x', 'Content-Type': 'application/json' }, body: '{}' },
    ],
    ['midjourney', 'https://www.midjourney.com/api/user-account', { headers: { 'X-CSRF-Protection': '1' } }],
    ['grok', 'https://grok.com/rest/subscriptions', {}],
    ['grok', 'https://grok.com/rest/rate-limits', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }],
    [
      'grok',
      'https://grok.com/grok_api_v2.GrokBuildBilling/GetGrokCreditsConfig',
      { method: 'POST', headers: { 'Content-Type': 'application/grpc-web+proto', 'X-Grpc-Web': '1' }, body: new Uint8Array(5) },
    ],
    ['perplexity', 'https://www.perplexity.ai/rest/billing/quota', {}],
    ['udio', 'https://www.udio.com/api/subscriptions', { headers: { accept: 'application/json' } }],
    ['leonardo', 'https://app.leonardo.ai/api/auth/get-session', {}],
  ] as const;
  for (const [provider, url, init] of ok) {
    assert.doesNotThrow(() => checkSiteRequest(provider, url, init as RequestInit), `${provider} ${url}`);
  }
});

test('the checked request keeps lower-case headers and turns bytes into numbers', () => {
  const req = checkSiteRequest('grok', 'https://grok.com/grok_api_v2.GrokBuildBilling/GetGrokCreditsConfig', {
    method: 'POST',
    headers: { 'Content-Type': 'application/grpc-web+proto', 'X-Grpc-Web': '1' },
    body: new Uint8Array([0, 0, 0, 0, 0]),
  });
  assert.deepEqual(req, {
    origin: 'https://grok.com',
    path: '/grok_api_v2.GrokBuildBilling/GetGrokCreditsConfig',
    method: 'POST',
    headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' },
    body: { kind: 'bytes', value: [0, 0, 0, 0, 0] },
  });
});

test('refuses another origin, even another provider’s', () => {
  assert.throws(() => checkSiteRequest('claude', 'https://chatgpt.com/api/auth/session'), SiteRequestRefused);
  assert.throws(() => checkSiteRequest('claude', 'https://evil.example/api/organizations'), SiteRequestRefused);
  assert.throws(() => checkSiteRequest('claude', 'http://claude.ai/api/organizations'), SiteRequestRefused);
  assert.throws(() => checkSiteRequest('leonardo', 'https://api.leonardo.ai/v1/graphql', { method: 'POST' }), SiteRequestRefused);
});

test('refuses paths, methods and query strings not on the list', () => {
  assert.throws(() => checkSiteRequest('claude', 'https://claude.ai/api/account'), SiteRequestRefused);
  assert.throws(() => checkSiteRequest('claude', 'https://claude.ai/api/organizations', { method: 'POST' }), SiteRequestRefused);
  assert.throws(() => checkSiteRequest('claude', 'https://claude.ai/api/organizations?x=1'), SiteRequestRefused);
  assert.throws(() => checkSiteRequest('claude', 'https://claude.ai/api/organizations/../../x/usage'), SiteRequestRefused);
  assert.throws(() => checkSiteRequest('claude', 'https://claude.ai/api/organizations/not-a-uuid/usage'), SiteRequestRefused);
  assert.throws(() => checkSiteRequest('claude', 'not a url'), SiteRequestRefused);
});

test('refuses headers not on the list and a body on a GET', () => {
  assert.throws(
    () => checkSiteRequest('claude', 'https://claude.ai/api/organizations', { headers: { Cookie: 'a=b' } }),
    SiteRequestRefused,
  );
  assert.throws(
    () => checkSiteRequest('midjourney', 'https://www.midjourney.com/api/user-account', { headers: { Authorization: 'x' } }),
    SiteRequestRefused,
  );
  assert.throws(
    () => checkSiteRequest('perplexity', 'https://www.perplexity.ai/rest/rate-limit/all', { body: 'x' }),
    SiteRequestRefused,
  );
});

test('each tab-read provider’s page origin is one of its granted sites', () => {
  for (const provider of TAB_READ_PROVIDERS) {
    assert.ok(PROVIDER_ORIGINS[provider]?.includes(SITE_REQUESTS[provider].tabPattern), provider);
  }
  assert.ok(isTabReadProvider('claude'));
  assert.ok(!isTabReadProvider('geminiConsumer'));
  assert.ok(!isTabReadProvider('elevenlabs'));
});
