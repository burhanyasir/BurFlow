import { describe, it, expect, vi } from 'vitest';
import { createWidgetHandoffHandler } from '../routes/widget-handoff';

/**
 * Competitor-parity slice A (server): lead/booking form preferred
 * slot validation + storage on the lead, phone-or-email contact.
 */

function harness() {
  const leads: any[] = [];
  const alerts: Array<{ lead: any; message: string }> = [];
  const conversationRepo: any = {
    findBySession: () => null,
    create: (tenantId: string, sessionId: string) =>
      ({ id: 'conv1', tenantId, sessionId, status: 'active', sessionState: 'active' }),
    updateStatus: vi.fn(),
    setSessionState: (id: string) => ({ id, status: 'active', sessionState: 'human_takeover' }),
  };
  const handoffRepo: any = {
    createOrReusePending: (input: any) => ({ handoff: { id: 'h1', ...input }, created: true }),
  };
  const leadRepo: any = {
    upsertBySession: (input: any) => {
      const lead = { id: 'lead1', ...input };
      leads.push(lead);
      return { lead, isNew: true };
    },
  };
  const handler = createWidgetHandoffHandler({
    conversationRepo, handoffRepo, leadRepo,
    onLeadCaptured: (lead: any, message: string) => alerts.push({ lead, message }),
  });
  const call = (body: any) => {
    let status = 200; let payload: any;
    const req: any = { tenantId: 't1', body, headers: {} };
    const res: any = {
      status: (c: number) => { status = c; return res; },
      json: (p: any) => { payload = p; return res; },
    };
    handler(req, res);
    return { status, payload };
  };
  return { call, leads, alerts };
}

const future = new Date(Date.now() + 86400000 * 5).toISOString().slice(0, 10);

describe('lead/booking form handoff (slice A)', () => {
  it('phone-only + name + preferred slot lands on the lead as a request', () => {
    const { call, leads, alerts } = harness();
    const r = call({
      sessionId: 's1', phone: '+92 300 1234567', name: 'Ali Raza',
      preferredDate: future, preferredTime: '15:30',
    });
    expect(r.status).toBe(200);
    expect(leads).toHaveLength(1);
    expect(leads[0].name).toBe('Ali Raza');
    expect(leads[0].phone).toBe('+92 300 1234567');
    expect(leads[0].metadata.bookingRequest).toEqual({
      preferredDate: future, preferredTime: '15:30', status: 'requested',
    });
    expect(alerts[0].message).toMatch(/Preferred booking slot \(to confirm\)/);
  });

  it('email-only still works, no slot = no bookingRequest metadata', () => {
    const { call, leads } = harness();
    expect(call({ sessionId: 's2', visitorEmail: 'a@b.com' }).status).toBe(200);
    expect(leads[0].metadata.bookingRequest).toBeUndefined();
  });

  it('contactless submit is a 400, not a silent handoff row', () => {
    const { call, leads } = harness();
    expect(call({ sessionId: 's3', name: 'No Contact' }).status).toBe(400);
    expect(leads).toHaveLength(0);
  });

  it('malformed / past slot is a 400 so the form keeps typed values', () => {
    const { call } = harness();
    expect(call({ sessionId: 's4', visitorEmail: 'a@b.com', preferredDate: '2020-01-01' }).status).toBe(400);
    expect(call({ sessionId: 's4', visitorEmail: 'a@b.com', preferredDate: 'next friday' }).status).toBe(400);
    expect(call({ sessionId: 's4', visitorEmail: 'a@b.com', preferredDate: '2027-02-30' }).status).toBe(400);
    expect(call({ sessionId: 's4', visitorEmail: 'a@b.com', preferredTime: '25:99' }).status).toBe(400);
  });
});
