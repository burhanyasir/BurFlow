import { describe, it, expect } from 'vitest';
import {
  evaluateProactiveFlows,
  validateProactiveRule,
  defaultProactiveRules,
  PROACTIVE_VERTICALS,
  ORDERING_VERTICALS,
  type ProactiveContext,
  type ProactiveRule,
} from '../services/proactive-flows';
import {
  createLocalChannelAdapters,
  maskChannelRecipient,
  CHANNEL_WINDOW_MS,
  type ChannelMessage,
} from '../services/channel-adapters';

const NOW = 1_800_000_000_000;

function ctx(over: Partial<ProactiveContext> = {}): ProactiveContext {
  return {
    vertical: 'ecommerce',
    pageType: 'product',
    consent: 'granted',
    now: NOW,
    timeOnPageMs: 60_000,
    ...over,
  };
}

describe('proactive flows: consent safety', () => {
  const rules = defaultProactiveRules('ecommerce');

  it('explicit mode (default): unknown / not_denied never fire', () => {
    for (const consent of ['unknown', 'not_denied'] as const) {
      const d = evaluateProactiveFlows(rules, ctx({ consent, exitIntent: true }));
      expect(d.action).toBe('suppress');
      expect(d.reasons).toContain('consent_not_granted');
    }
  });

  it('denied suppresses in both modes', () => {
    for (const consentMode of ['explicit', 'opt_out'] as const) {
      const d = evaluateProactiveFlows(rules, ctx({ consent: 'denied', consentMode, exitIntent: true }));
      expect(d.action).toBe('suppress');
      expect(d.reasons).toContain('consent_denied');
    }
  });

  it('DNT / GPC win over a granted flag', () => {
    for (const flag of [{ doNotTrack: true }, { globalPrivacyControl: true }]) {
      const d = evaluateProactiveFlows(rules, ctx({ ...flag, exitIntent: true }));
      expect(d.action).toBe('suppress');
      expect(d.reasons).toContain('browser_opt_out');
    }
  });

  it('opt_out mode fires on not_denied but explicit is the default', () => {
    const d = evaluateProactiveFlows(rules, ctx({
      consent: 'not_denied', consentMode: 'opt_out', exitIntent: true,
    }));
    expect(d.action).toBe('show');
  });

  it('engaged / dismissed visitors are never interrupted', () => {
    expect(evaluateProactiveFlows(rules, ctx({ engaged: true, exitIntent: true })).reasons)
      .toContain('engaged');
    expect(evaluateProactiveFlows(rules, ctx({ dismissed: true, exitIntent: true })).reasons)
      .toContain('dismissed');
  });
});

describe('proactive flows: triggers', () => {
  it('exit-intent needs the signal and minimum dwell', () => {
    const rules = defaultProactiveRules('clinic');
    expect(evaluateProactiveFlows(rules, ctx({
      vertical: 'clinic', exitIntent: true, timeOnPageMs: 3_000,
    })).action).toBe('suppress');
    const d = evaluateProactiveFlows(rules, ctx({
      vertical: 'clinic', exitIntent: true, timeOnPageMs: 20_000,
    }));
    expect(d.action).toBe('show');
    expect(d.trigger).toBe('exit_intent');
    expect(d.prompt?.options).toContain('Book an appointment');
  });

  it('time-on-page fires at threshold, not before', () => {
    const rules = defaultProactiveRules('saas');
    expect(evaluateProactiveFlows(rules, ctx({
      vertical: 'saas', pageType: 'pricing', timeOnPageMs: 59_999,
    })).action).toBe('suppress');
    const d = evaluateProactiveFlows(rules, ctx({
      vertical: 'saas', pageType: 'pricing', timeOnPageMs: 60_000,
    }));
    expect(d.action).toBe('show');
    expect(d.trigger).toBe('time_on_page');
  });

  it('cart-abandon needs items, idle time, and no purchase', () => {
    const rules = defaultProactiveRules('pet');
    const base = ctx({ vertical: 'pet', pageType: 'cart', timeOnPageMs: 5_000 });
    expect(evaluateProactiveFlows(rules, {
      ...base, cart: { itemCount: 0, idleMs: 999_999 },
    }).action).toBe('suppress');
    expect(evaluateProactiveFlows(rules, {
      ...base, cart: { itemCount: 2, idleMs: 10_000 },
    }).action).toBe('suppress');
    expect(evaluateProactiveFlows(rules, {
      ...base, cart: { itemCount: 2, idleMs: 999_999, purchased: true },
    }).action).toBe('suppress');
    const d = evaluateProactiveFlows(rules, {
      ...base, cart: { itemCount: 2, idleMs: 90_000 },
    });
    expect(d.action).toBe('show');
    expect(d.trigger).toBe('cart_abandon');
  });

  it('cart-abandon outranks exit-intent when both match', () => {
    const d = evaluateProactiveFlows(defaultProactiveRules('ecommerce'), ctx({
      pageType: 'cart', exitIntent: true,
      cart: { itemCount: 1, idleMs: 120_000 },
    }));
    expect(d.trigger).toBe('cart_abandon');
  });

  it('session cap and cooldown suppress repeats', () => {
    const rules = defaultProactiveRules('ecommerce');
    expect(evaluateProactiveFlows(rules, ctx({ shownCount: 1, exitIntent: true })).reasons)
      .toContain('session_cap');
    const capped: ProactiveRule[] = rules.map((r) => ({ ...r, maxPerSession: 3 }));
    expect(evaluateProactiveFlows(capped, ctx({
      shownCount: 1, lastShownAt: NOW - 60_000, exitIntent: true,
    })).reasons).toContain('cooldown');
    expect(evaluateProactiveFlows(capped, ctx({
      shownCount: 1, lastShownAt: NOW - 11 * 60_000, exitIntent: true,
    })).action).toBe('show');
  });

  it('renders only {businessName} and falls back honestly', () => {
    const rule: ProactiveRule = {
      id: 'x', trigger: 'time_on_page', verticals: ['generic'],
      minTimeOnPageMs: 1_000, message: 'Questions for {businessName}?',
    };
    const d = evaluateProactiveFlows([rule], ctx({ vertical: 'generic', businessName: 'Acme' }));
    expect(d.prompt?.message).toBe('Questions for Acme?');
    const d2 = evaluateProactiveFlows([rule], ctx({ vertical: 'generic' }));
    expect(d2.prompt?.message).toBe('Questions for us?');
  });
});

describe('proactive flows: per-vertical packs + leakage validation', () => {
  it('every default pack validates clean and stays in its vertical', () => {
    for (const vertical of PROACTIVE_VERTICALS) {
      const rules = defaultProactiveRules(vertical);
      for (const rule of rules) {
        expect(validateProactiveRule(rule), `${vertical}/${rule.id}`).toEqual({ ok: true, errors: [] });
        expect(rule.verticals).toEqual([vertical]);
      }
      const triggers = rules.map((r) => r.trigger);
      if (ORDERING_VERTICALS.includes(vertical)) {
        expect(triggers).toContain('cart_abandon');
      } else {
        expect(triggers).not.toContain('cart_abandon');
      }
    }
  });

  it('rejects cart-abandon for a clinic and SaaS copy for a store', () => {
    expect(validateProactiveRule({
      id: 'bad1', trigger: 'cart_abandon', verticals: ['clinic'], message: 'Still there?',
    }).ok).toBe(false);
    expect(validateProactiveRule({
      id: 'bad2', trigger: 'exit_intent', verticals: ['ecommerce'],
      message: 'Start free — book a demo before you go',
    }).ok).toBe(false);
    expect(validateProactiveRule({
      id: 'bad3', trigger: 'exit_intent', verticals: 'all',
      message: 'Questions about shipping?',
    }).ok).toBe(false);
  });

  it('rejects unverified incentive copy and unknown placeholders', () => {
    const base: ProactiveRule = {
      id: 'promo', trigger: 'exit_intent', verticals: ['ecommerce'],
      message: 'Wait — 20% off if you stay!',
    };
    expect(validateProactiveRule(base).ok).toBe(false);
    expect(validateProactiveRule({ ...base, incentiveVerified: true }).ok).toBe(true);
    expect(validateProactiveRule({ ...base, message: 'Hi {firstName}!' }).ok).toBe(false);
  });

  it('invalid rules are never evaluated (fail-closed)', () => {
    const d = evaluateProactiveFlows([
      { id: 'bad', trigger: 'cart_abandon', verticals: ['clinic'], message: 'Your cart misses you' },
    ], ctx({ vertical: 'clinic', cart: { itemCount: 1, idleMs: 999_999 } }));
    expect(d.action).toBe('suppress');
    expect(d.reasons).toContain('invalid_rules');
    expect(d.invalidRuleIds).toEqual(['bad']);
  });

  it('a rule for another vertical does not fire here', () => {
    const d = evaluateProactiveFlows(defaultProactiveRules('restaurant'), ctx({
      vertical: 'clinic', exitIntent: true,
    }));
    expect(d.action).toBe('suppress');
    expect(d.reasons).toContain('no_rule_matched');
  });
});

function waMsg(over: Partial<ChannelMessage> = {}): ChannelMessage {
  return {
    tenantId: 'tenant-1',
    channel: 'whatsapp',
    recipient: '+923001234567',
    text: 'Your cart is waiting — any questions?',
    consent: { optedIn: true, source: 'checkout_checkbox', at: NOW - 1000 },
    lastInboundAt: NOW - 60_000,
    idempotencyKey: 'k-1',
    now: NOW,
    ...over,
  };
}

describe('channel adapters: local dry-run stubs', () => {
  it('queues a consented in-window WhatsApp send, masked, no network', async () => {
    const { whatsapp } = createLocalChannelAdapters();
    expect(whatsapp.live).toBe(false);
    const r = await whatsapp.send(waMsg());
    expect(r.status).toBe('queued_dry_run');
    expect(r.viaTemplate).toBe(false);
    expect(r.recipientMasked).toBe('***67');
    expect(whatsapp.outbox).toHaveLength(1);
    expect(JSON.stringify(whatsapp.outbox)).not.toContain('923001234567');
  });

  it('web consent alone never authorises a channel send', async () => {
    const { whatsapp, instagram } = createLocalChannelAdapters();
    expect((await whatsapp.send(waMsg({ consent: { optedIn: false } }))).reason)
      .toBe('consent_missing');
    // Opted-in flag without source/timestamp is not a consent record.
    expect((await whatsapp.send(waMsg({
      idempotencyKey: 'k-2', consent: { optedIn: true },
    }))).reason).toBe('consent_missing');
    expect((await instagram.send({
      ...waMsg(), channel: 'instagram', recipient: '1234567890',
      consent: { optedIn: false }, idempotencyKey: 'k-3',
    })).reason).toBe('consent_missing');
  });

  it('opt-out wins over opt-in', async () => {
    const { whatsapp } = createLocalChannelAdapters();
    const r = await whatsapp.send(waMsg({
      consent: { optedIn: true, source: 'checkout_checkbox', at: NOW, optedOut: true },
    }));
    expect(r).toMatchObject({ status: 'suppressed', reason: 'opted_out' });
    expect(whatsapp.outbox).toHaveLength(0);
  });

  it('outside 24h: WhatsApp needs a template, Instagram suppresses', async () => {
    const { whatsapp, instagram } = createLocalChannelAdapters();
    const stale = NOW - CHANNEL_WINDOW_MS - 1;
    expect((await whatsapp.send(waMsg({ lastInboundAt: stale }))).reason)
      .toBe('template_required');
    const templated = await whatsapp.send(waMsg({
      lastInboundAt: stale, templateName: 'cart_reminder_v1', idempotencyKey: 'k-t',
    }));
    expect(templated).toMatchObject({ status: 'queued_dry_run', viaTemplate: true });
    expect((await instagram.send({
      ...waMsg(), channel: 'instagram', recipient: '1234567890',
      lastInboundAt: stale, idempotencyKey: 'k-ig',
    })).reason).toBe('outside_24h_window');
  });

  it('validates recipient shape, length caps and idempotency', async () => {
    const { whatsapp, instagram } = createLocalChannelAdapters();
    expect((await whatsapp.send(waMsg({ recipient: '03001234567' }))).reason)
      .toBe('invalid_recipient');
    // Instagram usernames are not addressable; scoped ids only.
    expect((await instagram.send({
      ...waMsg(), channel: 'instagram', recipient: 'some.user', idempotencyKey: 'k-u',
    })).reason).toBe('invalid_recipient');
    expect((await instagram.send({
      ...waMsg(), channel: 'instagram', recipient: '1234567890',
      text: 'x'.repeat(1001), idempotencyKey: 'k-long',
    })).reason).toBe('text_too_long');
    await whatsapp.send(waMsg());
    expect((await whatsapp.send(waMsg())).reason).toBe('duplicate');
    expect(whatsapp.outbox).toHaveLength(1);
  });

  it('masks recipients for logs', () => {
    expect(maskChannelRecipient('whatsapp', '+923001234567')).toBe('***67');
    expect(maskChannelRecipient('instagram', '1234567890')).toBe('ig:***90');
  });
});
