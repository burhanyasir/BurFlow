/**
 * Phase 1B 20-angle verification fixes: regression tests for the
 * confirmed P0/P1s (console-email false "sent", STOP variants,
 * reminder-after-slot, webhook strip gaps, Roman-Urdu order intent,
 * catalogue asks, history binding, whop-as-store, consent supersede).
 */
import { describe, it, expect } from 'vitest';
import { isStopMessage, dueReminders, notifyVisitor, consentRecord, isOptedOut } from '../services/booking-lifecycle';
import { stripConsentInternals } from '../services/webhook-dispatcher';
import { searchAllLeads } from '../services/reminder-dispatch';
// @ts-ignore cross-package source import for unit coverage
import { isOrderIntent, isCatalogueAsk, buildProductOrderFlow } from '../../../conversation-orchestrator/src/advanced-sales';

describe('verify20 fixes', () => {
  it('STOP variants are honoured, booking phrases are not STOP', () => {
    for (const s of ['STOP', 'stop please', 'please stop', 'unsubscribe me',
      'stop messaging me', 'opt out please', 'band kar do', 'messages band karo'])
      expect(isStopMessage(s), s).toBe(true);
    for (const s of ['stop booking', 'cancel my booking', 'please stop by tomorrow'])
      expect(isStopMessage(s), s).toBe(false);
  });

  it('notifyVisitor never claims sent when email is not configured', async () => {
    const o = await notifyVisitor(
      { id: 'b', status: 'confirmed', email: 'a@b.com', date: '2026-12-20', time: '10:00' } as any,
      async () => true, 'Biz', new Date(), false);
    expect(o.status).toBe('not_configured');
  });

  it('reminder is not due after the slot started', () => {
    const due = dueReminders({ id: 'b', status: 'confirmed', reminders: [
      { status: 'queued', dueAtUtc: '2026-12-20T10:00:00Z', offsetMinutes: 60 },
    ] } as any, new Date('2026-12-20T11:30:00Z'));
    expect(due).toHaveLength(0);
    const before = dueReminders({ id: 'b', status: 'confirmed', reminders: [
      { status: 'queued', dueAtUtc: '2026-12-20T10:00:00Z', offsetMinutes: 60 },
    ] } as any, new Date('2026-12-20T10:30:00Z'));
    expect(before).toHaveLength(1);
  });

  it('webhook strip removes doNotContact/suppressed internals', () => {
    const out: any = stripConsentInternals({
      doNotContact: true, suppressed: true, name: 'A',
      autopilot: { optOut: true, stage: 'x' },
    });
    expect(out).toEqual({ name: 'A', autopilot: { stage: 'x' } });
  });

  it('fresh booking consent supersedes an earlier STOP', () => {
    const meta = { optOut: true, consent: false, ...consentRecord('booking_request') };
    expect(isOptedOut(meta)).toBe(false);
  });

  it('searchAllLeads pages past 1000', () => {
    const repo = { searchLeads: (_t: string, p: any) => ({
      leads: Array.from({ length: p.page === 1 ? 1000 : 5 }, (_, i) => ({ id: `${p.page}-${i}` })),
      total: 1005,
    }) } as any;
    expect(searchAllLeads(repo, 't')).toHaveLength(1005);
  });

  it('Roman Urdu order intent + no bare-buy false positives', () => {
    for (const s of ['ye vest kharidna hai', 'order krna hai', 'lena chahta hun', 'cart mein dal do'])
      expect(isOrderIntent(s), s).toBe(true);
    for (const s of ['do you buy used phones?', 'purchase history dikhao', 'buying guide chahiye'])
      expect(isOrderIntent(s), s).toBe(false);
  });

  it('catalogue asks: best-for, Roman Urdu', () => {
    for (const s of ['best product for my husky', 'sab se best product konsa hai', 'top products dikhao'])
      expect(isCatalogueAsk(s), s).toBe(true);
  });

  it('"buy this" binds the most recently discussed product', () => {
    const flow: any = buildProductOrderFlow({
      message: 'buy this',
      history: ['Tell me about the Cooling Mat', 'Actually show me the Cooling Vest'],
      cards: [
        { title: 'Cooling Mat', price: 'A$10', url: 'https://x.example/mat' },
        { title: 'Cooling Vest', price: 'A$59', url: 'https://x.example/vest' },
      ],
      knowledge: '', capability: { ordering: true, vertical: 'pet', pet: true },
    });
    expect(flow.orderContext.productTitle).toBe('Cooling Vest');
  });

  it('whop.com is never presented as the store website', () => {
    const flow: any = buildProductOrderFlow({
      message: 'I want to order the Cooling Vest',
      cards: [
        { title: 'Cooling Vest', price: 'A$59.95' },
        { title: 'Mat', price: 'A$10', url: 'https://whop.com/wagbreeze/mat' },
      ],
      knowledge: '', capability: { ordering: true, vertical: 'pet', pet: true },
    });
    expect(flow.reply).not.toContain('store website is https://whop.com');
  });
});
