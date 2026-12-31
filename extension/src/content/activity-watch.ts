/**
 * Content script for sites the service worker reads by itself (cookie fetches):
 * when you send a message or start a generation, ask the service worker to
 * refresh that site now. Sends only the provider id — nothing from the page.
 */
import { mayReadHere } from './may-read';
import { newReplyId, watchActivity, type PageSignals } from './after-activity';
import { watchSiteOpened } from './site-opened';
import { sendQuietly } from './quiet-runtime';

// Endpoints seen live (2026-11-30) or the sites' well-known send/generate calls.
const RULES: ReadonlyArray<{ host: RegExp; provider: string; send: RegExp; signals?: PageSignals }> = [
  { host: /(^|\.)chatgpt\.com$/, provider: 'chatgpt', send: /\/backend-api\/(f\/)?conversation(\?|$)/ },
  // claude.ai moved sends to an RPC call (seen live 2026-12-23); the old REST path stays for older builds.
  { host: /(^|\.)claude\.ai$/, provider: 'claude', send: /\/chat_conversations\/[^/]+\/(retry_)?completion|\/claudeai-rpc\/[\w.]*ConversationService\/PerformAction/ },
  // grok.com now sends from a Web Worker (unseen here, 2026-12-23): a chat reply's id lands in the
  // address as ?rid=; Grok Bot leaves only its screen-reader status line, which goes "" → "Working"
  // ("Thinking") → "" per reply (once "Grok finished responding"). Bot spends the paid weekly pool.
  {
    host: /(^|\.)grok\.com$/,
    provider: 'grok',
    send: /\/rest\/app-chat\/conversations\/(new|[^/]+\/responses)/,
    signals: { url: newReplyId, status: /^(working|thinking)$|finished responding/i },
  },
  { host: /(^|\.)perplexity\.ai$/, provider: 'perplexity', send: /\/rest\/sse\/perplexity_ask/ },
  { host: /(^|\.)midjourney\.com$/, provider: 'midjourney', send: /\/api\/(app\/)?submit-jobs/ },
  { host: /(^|\.)udio\.com$/, provider: 'udio', send: /\/api\/generate-proxy/ },
];

// Set by build.mjs; used directly so Chrome and Edge bundles drop the Safari part.
declare const __SAFARI_BUILD__: boolean;

const rule = RULES.find((r) => r.host.test(location.hostname));
if (rule && __SAFARI_BUILD__) {
  watchSiteOpened(() => {
    void (async () => {
      if (!(await mayReadHere())) return;
      // Background restarting — the next visit or alarm catches up.
      await sendQuietly({ kind: 'SITE_OPENED', provider: rule.provider });
    })();
  });
}
if (rule) {
  watchActivity(rule.send, () => {
    void (async () => {
      // Before consent, not even "you used this site" leaves the page.
      if (!(await mayReadHere())) return;
      // Service worker restarting — its periodic poll catches up.
      await sendQuietly({ kind: 'SITE_ACTIVITY', provider: rule.provider });
    })();
  }, rule.signals);
}
