import { describe, it, expect } from 'vitest';
import { featuresReply, followUpFeatureReply } from '../advanced-sales';

// Team4 2026-12-25 04:32 PKT flag: "See Features" WhatsApp channel ko
// confirmed feature list karta tha jabke customer ke liye self-serve
// built nahi (operator-configured single tenant, capability-sales
// direct ask par honest deny karta hai — contradiction). Bare
// "WhatsApp channel" KB line ya sirf whatsapp mention confirmed
// channel claim NAHI banna chahiye; affirmative listed channel
// (included/available/live/supported) phir bhi list ho.

const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nLead capture\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nWhatsApp channel\nFree plan to start',
].join('\n\n');

const SAAS = { vertical: 'saas', trialDemo: true };

describe('WhatsApp channel claim honesty (See Features)', () => {
  it('bare "WhatsApp channel" KB line is not a confirmed feature', () => {
    const out = featuresReply('See Features', SAAS, HOME_KB) || '';
    expect(out).toMatch(/Lead capture/);
    expect(out).not.toMatch(/WhatsApp/);
  });

  it('operator-configured caveat line is not a confirmed feature', () => {
    const kb = HOME_KB + '\n\n[Channels] WhatsApp is operator-configured for a single tenant, not self-serve per workspace.';
    const out = featuresReply('See Features', SAAS, kb) || '';
    expect(out).not.toMatch(/WhatsApp/);
  });

  it('affirmatively listed WhatsApp channel still lists', () => {
    const kb = HOME_KB.replace('WhatsApp channel', 'WhatsApp channel included on every plan');
    const out = featuresReply('See Features', SAAS, kb) || '';
    expect(out).toMatch(/WhatsApp channel/);
  });

  it('follow-up ask on bare line does not affirm the channel', () => {
    const out = followUpFeatureReply(
      'aur usme WhatsApp channel hai?', SAAS, HOME_KB, 'roman-urdu',
      ['Pro plan price?']) || '';
    expect(out).not.toMatch(/listed features mein hai/);
    expect(out).toMatch(/WhatsApp/);
  });

  it('follow-up ask affirms an affirmatively listed channel', () => {
    const kb = HOME_KB.replace('WhatsApp channel', 'WhatsApp channel included on every plan');
    const out = followUpFeatureReply(
      'aur usme WhatsApp channel hai?', SAAS, kb, 'roman-urdu',
      ['Pro plan price?']) || '';
    expect(out).toMatch(/listed features mein hai/);
  });
});
