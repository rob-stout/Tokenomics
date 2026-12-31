import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { newReplyId } from './after-activity';

const C = 'https://grok.com/c/a6470b75-d226-43b7-9597-ed1944e06078';

test('newReplyId: a new ?rid= is a reply (Grok sends from a worker, seen live 2026-12-23)', () => {
  assert.equal(newReplyId(`${C}?rid=9e0c2ed5`, `${C}?rid=10332e70`), true);
  // First reply of a new chat: / → /c/<id>?rid=…
  assert.equal(newReplyId('https://grok.com/', `${C}?rid=10332e70`), true);
});

test('newReplyId: the same reply, no rid, or a bad address is not', () => {
  assert.equal(newReplyId(`${C}?rid=10332e70`, `${C}?rid=10332e70#x`), false);
  assert.equal(newReplyId(`${C}?rid=10332e70`, C), false);
  assert.equal(newReplyId('https://grok.com/', 'https://grok.com/bot/123'), false);
  assert.equal(newReplyId('nonsense', 'also nonsense'), false);
});
