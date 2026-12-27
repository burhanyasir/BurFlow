import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { buildChannelHub, computeSla } from '../services/copilot-autopilot';

// dash1353 (bounded-scan honesty): the autopilot "Chats waiting"
// inbox is capped at the top 50 open rows in buildChannelHub, and
// the overview SLA rows are capped at 50 in the route — but neither
// surface said so. `truncated` only covers the 5k-conversation /
// 50k-lead scan bound (hunt0353), so an owner with 60 open chats
// (well inside the scan) saw exactly 50 rows with no indication
// that 10 waiting chats were hidden, while the SLA stat cards
// above the list counted all 60. The list posed as complete.
// Fix: hub returns inboxTotal (open rows before the cap), overview
// sla carries rowsTotal, and the hub page renders "Showing 50 of N"
// when capped. Scan `truncated` semantics unchanged.

const NOW = new Date('2026-12-27T00:00:00.000Z');
const POLICY = { firstResponseMinutes: 30 } as any;

function entry(i: number, closed = false): any {
  const at = new Date(NOW.getTime() - (i + 1) * 60_000).toISOString();
  return {
    conversation: {
      id: `conv-${i}`,
      sessionId: `sess-${i}`,
      sessionState: closed ? 'closed' : 'active',
      status: closed ? 'ended' : 'active',
      assignedAgentId: null,
    },
    messages: [{ role: 'user', content: `help ${i}`, createdAt: at, sequenceNumber: 1 }],
    lead: null,
  };
}

function hub(open: number, closed = 0, truncated = false) {
  const entries = [
    ...Array.from({ length: open }, (_, i) => entry(i)),
    ...Array.from({ length: closed }, (_, i) => entry(10_000 + i, true)),
  ];
  const sla = computeSla(entries, POLICY, NOW);
  return buildChannelHub({
    entries, leads: [], widgetConfig: null, whatsappConfigured: false, sla, truncated,
  }) as any;
}

describe('autopilot inbox top-50 cap honesty (dash1353)', () => {
  it('60 open chats: inbox capped at 50 and inboxTotal says 60', () => {
    const h = hub(60);
    expect(h.inbox.length).toBe(50);
    expect(h.inboxTotal).toBe(60);
    expect(h.truncated).toBe(false);
  });

  it('exactly 50 open chats: not capped, inboxTotal equals shown', () => {
    const h = hub(50);
    expect(h.inbox.length).toBe(50);
    expect(h.inboxTotal).toBe(50);
  });

  it('closed chats never inflate inboxTotal', () => {
    const h = hub(3, 70);
    expect(h.inbox.length).toBe(3);
    expect(h.inboxTotal).toBe(3);
  });

  it('scan truncated flag passes through unchanged alongside inboxTotal', () => {
    const h = hub(60, 0, true);
    expect(h.truncated).toBe(true);
    expect(h.inboxTotal).toBe(60);
  });

  it('overview route carries sla rowsTotal beside the 50-row cap', () => {
    const route = readFileSync(join(__dirname, '../routes/copilot-autopilot.ts'), 'utf8');
    expect(route).toContain('rowsTotal: sla.rows.length');
    expect(route).toContain('inboxTotal: hub.inboxTotal');
  });

  it('hub page renders showing-of when the inbox is capped', () => {
    const page = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/autopilot/AutopilotHubPage.tsx'),
      'utf8',
    );
    expect(page).toContain('inboxTotal');
    expect(page).toMatch(/Showing \{.*inbox.*\} of \{.*inboxTotal/);
  });
});
