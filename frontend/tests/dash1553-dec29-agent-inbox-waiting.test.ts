// Run: node --test tests/dash1553-dec29-agent-inbox-waiting.test.ts (from frontend/)
//
// dash1553-dec29 — a visitor who asks for a person is flipped to
// human_takeover with no assigned agent. The Agent Inbox keyed
// "You are replying", the Yours filter/count and the composer on
// sessionState alone, so waiting visitors read as already answered
// and Send always 403'd (message route requires the assigned
// agent), while "Reply yourself" was hidden. Ownership must key on
// assignedAgentId.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  isSessionMine,
  isSessionHeldByOther,
  agentSessionStateLabel,
} from '../src/lib/agent-inbox-core.ts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('unassigned takeover is waiting, not yours', () => {
  const waiting = { sessionState: 'human_takeover', assignedAgentId: null };
  assert.equal(isSessionMine(waiting, 'me'), false);
  assert.equal(isSessionHeldByOther(waiting, 'me'), false);
  assert.equal(agentSessionStateLabel(waiting, 'me'), 'Waiting for you');
});

test('assigned takeover is mine only for the assigned member', () => {
  const held = { sessionState: 'human_takeover', assignedAgentId: 'me' };
  assert.equal(isSessionMine(held, 'me'), true);
  assert.equal(agentSessionStateLabel(held, 'me'), 'You are replying');
  assert.equal(isSessionMine(held, 'teammate'), false);
  assert.equal(isSessionHeldByOther(held, 'teammate'), true);
  assert.equal(agentSessionStateLabel(held, 'teammate'), 'Teammate is replying');
});

test('ai-managed and closed labels are unchanged', () => {
  assert.equal(agentSessionStateLabel({ sessionState: 'ai_managed' }, 'me'), 'Agent is replying');
  assert.equal(agentSessionStateLabel({ sessionState: 'closed' }, 'me'), 'Closed');
  assert.equal(isSessionMine({ sessionState: 'ai_managed', assignedAgentId: 'me' }, 'me'), false);
});

test('agent inbox page keys filter, label and composer on assignment', () => {
  const page = read('../src/pages/admin/agent/AgentInboxPage.tsx');
  assert.match(page, /from '..\/..\/..\/lib\/agent-inbox-core'/);
  assert.match(page, /agentSessionStateLabel\(session, myId\)/);
  assert.match(page, /agentSessionStateLabel\(selected, myId\)/);
  assert.match(page, /isSessionMine\(s, myId\)/);
  assert.match(page, /const isTakenOver = selected \? isSessionMine\(selected, myId\) : false/);
  // The old state-only ownership checks are gone.
  assert.doesNotMatch(page, /s\.sessionState === 'human_takeover'/);
  assert.doesNotMatch(page, /selected\?\.sessionState === 'human_takeover'/);
});
