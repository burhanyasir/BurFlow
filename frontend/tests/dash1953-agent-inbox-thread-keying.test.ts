// Run: node --test tests/dash1953-agent-inbox-thread-keying.test.ts (from frontend/)
// Hunt-1853 H2: AgentInboxPage never cleared `messages` on select and
// refreshThread swallowed errors, so a failed load for visitor B
// rendered visitor A's messages under B's name (takeover/composer act
// on B); a failed first load rendered false "No messages yet".
// Hunt-1853 M1 residual: KnowledgeDashboard's who-can panel exists,
// but while auth is still loading loadDocs flips `loading` false and
// the render falls through to the full page — false "Add your
// business info" empty state + dead scanner button for any role
// until auth resolves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

let core: any = null;
try {
  core = await import('../src/lib/agent-inbox-core.ts');
} catch { /* asserted per-test */ }

test('messagesForConversation never returns another visitor\'s messages', () => {
  assert.equal(typeof core?.messagesForConversation, 'function',
    'agent-inbox-core must export messagesForConversation');
  const msgs = [
    { id: 'a1', conversationId: 'conv-a', content: 'A secret' },
    { id: 'b1', conversationId: 'conv-b', content: 'B hello' },
  ];
  assert.deepEqual(core.messagesForConversation(msgs, 'conv-b').map((m: any) => m.id), ['b1']);
  assert.deepEqual(core.messagesForConversation(msgs, 'conv-c'), []);
  assert.deepEqual(core.messagesForConversation(msgs, null), []);
  assert.deepEqual(core.messagesForConversation([], 'conv-a'), []);
});

test('AgentInboxPage keys thread + error by conversation and clears on new selection', () => {
  const src = read('../src/pages/admin/agent/AgentInboxPage.tsx');
  // Thread state carries its conversationId; render derives from the
  // selected id only, so stale messages cannot render under a new name.
  assert.match(src, /messagesForConversation\(/);
  assert.match(src, /threadError/);
  // selectSession clears the previous thread/error before loading.
  const select = src.slice(src.indexOf('const selectSession'), src.indexOf('const handleTakeover'));
  assert.match(select, /setThread\(null\)/);
  assert.match(select, /setThreadError\(null\)/);
  // refreshThread records failures instead of swallowing them.
  const refresh = src.slice(src.indexOf('const refreshThread'), src.indexOf('// Short-poll'));
  assert.doesNotMatch(refresh, /catch \{\}/);
  assert.match(refresh, /setThreadError\(/);
});

test('failed thread load shows retry banner, never false "No messages yet"', () => {
  const src = read('../src/pages/admin/agent/AgentInboxPage.tsx');
  assert.match(src, /role="alert"[^>]*>[\s\S]{0,400}Retry/);
  // Empty state only for a successfully loaded thread of THIS visitor.
  assert.match(src, /threadLoadedForSelected && visibleMessages\.length === 0/);
});

test('KnowledgeDashboard never renders scanner/empty state while auth loads', () => {
  const src = read('../src/pages/admin/knowledge/KnowledgeDashboard.tsx');
  assert.match(src, /Owners and admins only/);
  // Auth-loading must hit the skeleton gate, not fall through to the
  // full page (loadDocs already flipped `loading` false by then).
  assert.match(src, /if \(authLoading \|\| \(loading && !monitoring\)\)/);
});
