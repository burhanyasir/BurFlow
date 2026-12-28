// Team4 2026-12-28 14:32 PKT — chat-composer residuals after
// fe1232 (bidi prose surfaces). The composers a person actually
// types a visitor-language message into were still LTR-only:
// landing/demo chat inputs (LandingChatWidget, ChatWidgetDemo,
// LiveDemoWidget) had placeholder-only naming (no label at all —
// placeholder is not an accessible name and vanishes on typing)
// and no dir, so Arabic/Urdu typing stayed left-aligned with
// neutrals reordering; the human-reply composers (OwnerInbox
// ticket + conversation replies, AgentInbox reply) were labelled
// but also had no dir, so an owner/agent replying in the
// visitor's RTL language typed into an LTR box. Onboarding
// Step8 + knowledge tester inputs already got dir="auto" in
// fe1232 — these six are the remaining chat composers.
// Fix: dir="auto" on all six; aria-label on the three
// placeholder-only visitor inputs. Source evidence only, no
// visual claim — VM visual at ship gate still owed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

test('landing chat widget input: dir=auto + accessible name, not placeholder-only', () => {
  const src = read('src/components/landing/LandingChatWidget.tsx');
  assert.match(src, /<input\s+dir="auto"\s+aria-label="Ask anything"/);
});

test('chat widget demo input: dir=auto + accessible name, not placeholder-only', () => {
  const src = read('src/components/landing/ChatWidgetDemo.tsx');
  assert.match(src, /<input dir="auto" aria-label="Ask anything"/);
});

test('live demo widget input: dir=auto + accessible name, not placeholder-only', () => {
  const src = read('src/pages/landing/LiveDemoWidget.tsx');
  assert.match(src, /<input\s+dir="auto"\s+aria-label="Type a question"/);
});

test('owner inbox: both human-reply textareas dir=auto (labels kept)', () => {
  const src = read('src/pages/admin/owner/OwnerInbox.tsx');
  assert.match(src, /<textarea\s+id="owner-ticket-reply"\s+dir="auto"/);
  assert.match(src, /<textarea\s+id="owner-conv-reply"\s+dir="auto"/);
  assert.match(src, /htmlFor="owner-ticket-reply"/, 'ticket label kept');
  assert.match(src, /htmlFor="owner-conv-reply"/, 'conversation label kept');
});

test('agent inbox: reply-to-visitor textarea dir=auto (label kept)', () => {
  const src = read('src/pages/admin/agent/AgentInboxPage.tsx');
  assert.match(src, /<textarea\s+id="agent-reply"\s+dir="auto"/);
  assert.match(src, /htmlFor="agent-reply"/, 'agent label kept');
});
