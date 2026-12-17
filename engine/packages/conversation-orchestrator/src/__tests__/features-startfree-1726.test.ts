import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { featuresReply } from '../advanced-sales';

// Burhan 17:31 addendum + 17:32 override (batch B): Start Free AND
// Book a Demo chips/actions -> signup page link (SaaS only); a typed
// "book a demo" still opens the in-chat booking form (chat route);
// "See Features" lists real grounded features per vertical, never a
// weak "See BurFlow in action >." dead end.

const SAAS_KB =
  'BurFlow is an AI sales agent. Verified answers from your own website knowledge. ' +
  'Lead capture and in-chat booking requests. Analytics and reporting dashboard. ' +
  'Scan your website so the agent learns your offer. Embeddable chat widget. ' +
  'Free plan $0, Starter $29/month, Pro $49/month, Advanced $99/month. Book a demo.';
const CLINIC_KB =
  'Dental cleaning A$95. Teeth whitening A$249. Dental implants and braces. ' +
  'Check-ups Monday to Friday. Book an appointment. Doctor and patients welcome.';
const RESTAURANT_KB =
  'Our menu: chicken biryani A$22, burger A$18. Table reservations available. ' +
  'Delivery takes 45-60 minutes. Takeaway available. Open 11am to 10pm.';

async function ask(type: string, knowledge: string, message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => knowledge,
    getBusinessKnowledge: () => knowledge,
    getAvailableTopics: () => [],
    getTopicResponse: () => null,
    resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: type, knowledgeBaseProvider: provider,
    businessProfile: { companyName: 'Example', businessType: type },
  } as any) as Promise<any>;
}

describe('Start Free chip -> signup link, SaaS only', () => {
  it('SaaS: Start Free carries the /signup CTA link', async () => {
    const out = await ask('SaaS software', SAAS_KB, 'Start Free');
    expect(out.cta).toMatchObject({ primaryCTA: 'start_free_trial', label: 'Start Free', link: '/signup' });
    expect(out.responseText).toContain('/signup');
  });

  it.each([
    ['Dental clinic', CLINIC_KB],
    ['Restaurant', RESTAURANT_KB],
    ['Pet store', 'Dog harness A$39.95. Add to cart. Free shipping. Returns within 30 days.'],
  ])('%s: Start Free never yields a signup/trial CTA', async (type, kb) => {
    const out = await ask(type, kb, 'Start Free');
    const ctaText = `${out.cta?.primaryCTA || ''} ${out.cta?.label || ''} ${out.cta?.link || ''}`;
    expect(ctaText).not.toMatch(/trial|signup|start free/i);
    const chipText = (out.quickReplies || []).map((qr: any) => `${qr.label} ${qr.payload}`).join(' ');
    expect(chipText).not.toMatch(/start free|\/signup/i);
  });

  it('Book a Demo chip/action links to signup (override), SaaS only', async () => {
    const out = await ask('SaaS software', SAAS_KB, 'What are the pricing plans?');
    const demoChips = (out.quickReplies || []).filter((qr: any) => /demo/i.test(qr.label || ''));
    expect(demoChips.length).toBeGreaterThan(0);
    for (const chip of demoChips) {
      expect(chip.action).toBe('navigate');
      expect(chip.payload).toBe('/signup');
    }
    if (out.cta?.primaryCTA === 'book_demo') expect(out.cta.link).toBe('/signup');
    const clinic = await ask('Dental clinic', CLINIC_KB, 'What are the pricing plans?');
    const clinicChips = (clinic.quickReplies || []).map((qr: any) => `${qr.label} ${qr.payload}`).join(' ');
    expect(clinicChips).not.toMatch(/demo|\/signup/i);
  });
});

describe('See Features: grounded per-vertical list', () => {
  it('SaaS lists KB-evidenced features only', async () => {
    const out = await ask('SaaS software', SAAS_KB, 'See Features');
    expect(out.responseText).toContain('Verified answers');
    expect(out.responseText).toContain('Lead capture');
    expect(out.responseText).toContain('Analytics');
    expect(out.responseText).not.toMatch(/See BurFlow in action >\.?\s*$/);
    // WhatsApp / integrations are not in this KB — never invented.
    expect(out.responseText).not.toMatch(/WhatsApp|Integrations and API/);
  });

  it('clinic lists services, not SaaS features', async () => {
    const out = await ask('Dental clinic', CLINIC_KB, 'View services');
    expect(out.responseText).toContain('Dental cleaning');
    expect(out.responseText).toContain('Teeth whitening');
    expect(out.responseText).not.toMatch(/lead capture|analytics|chat widget|start free/i);
  });

  it('restaurant lists menu/reservation facts, not SaaS features', () => {
    const reply = featuresReply('See Features', { vertical: 'restaurant' }, RESTAURANT_KB);
    expect(reply).toContain('Table reservations');
    expect(reply).toContain('Delivery');
    expect(reply).not.toMatch(/lead capture|analytics|pricing plans/i);
  });

  it('no KB evidence: honest no-list reply with the vertical next step', () => {
    const reply = featuresReply('See Features', { vertical: 'saas', trialDemo: true }, 'Welcome to our website.');
    expect(reply).toContain('do not have a feature list listed');
    expect(reply).toMatch(/book a demo/i);
    expect(reply).not.toMatch(/lead capture|analytics/i);
  });

  it('non-feature questions are not intercepted', () => {
    expect(featuresReply('How much is the Pro plan?', { vertical: 'saas', trialDemo: true }, SAAS_KB)).toBeNull();
    expect(featuresReply('How much is dental cleaning?', { vertical: 'clinic' }, CLINIC_KB)).toBeNull();
  });
});
