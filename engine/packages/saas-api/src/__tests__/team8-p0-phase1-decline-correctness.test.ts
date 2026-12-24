/**
 * Team 8 — P0 Phase 1 decline-detection correctness
 * (2026-12-24 06:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop). Design-decision items (docRepo countByStatus,
 * cluster race, record idempotency, live admin write-cap,
 * verifiedPrices/foreignBusinessNames wiring, bare "not listed
 * here." fragment forms) untouched.
 *
 * Agli asal dark-stack correctness class: DECLINE_PATTERNS ka
 * listed-anchor sirf guess-refusal tha ("listed nahi hai ... andaza
 * nahi lagaunga" / "not listed here ... will not guess"). Lekin
 * brain (conversation-orchestrator/advanced-sales.ts) ki asal
 * decline family ka bara hissa cannot-confirm/promise wording hai:
 * "refund policy yahan listed nahi hai, is liye main refund ka wada
 * nahi kar sakta", "A warranty isn't listed here, so I can't
 * confirm any warranty period", "not listed in the information
 * here, so I won't invent a number of minutes". Ye sab decline
 * flag NAHI karti theen — score 100, knowledge gap record hi nahi,
 * owner ko refund/warranty/card/international-delivery jaisay
 * fixable gaps kabhi dikhtay hi nahi thay. Anchor wahi rakho
 * (listed-nahi + refusal clause), refusal alfaaz asal emitted
 * forms tak barhao; partial-helpful jawab (main ask answered,
 * side shart listed nahi) aur bina listed-anchor ke cannot-promise
 * (delivery-date estimate) decline NAHI bannay chahiyein.
 */
import { describe, it, expect } from 'vitest';
import { classifyTurn } from '../services/knowledge-quality/turn-signals';
import { knowledgeQualityEnabled } from '../services/knowledge-quality/knowledge-quality-store';

const turn = (question: string, responseText: string, businessType = 'ecommerce') =>
  classifyTurn({ question, responseText, businessType });

describe('emitted cannot-confirm/promise declines record the knowledge gap', () => {
  it('Roman Urdu wada/confirm nahi kar sakta forms', () => {
    const refund = turn(
      'Refund policy kya hai?',
      'Paisay wapas (refund) ki policy yahan listed nahi hai, is liye main refund ka wada nahi kar sakta — team se confirm kar lein.',
    );
    expect(refund.flags.decline).toBe(true);
    expect(refund.flags.declineInScope).toBe(true);
    expect(refund.isKnowledgeGap).toBe(true);
    expect(refund.gapReason).toBe('decline_in_scope');
    expect(refund.score).toBe(75);

    const card = turn(
      'Card se payment ho sakti hai?',
      'Card se payment yahan listed nahi hai, is liye main card ka wada nahi kar sakta.',
    );
    expect(card.flags.declineInScope).toBe(true);
    expect(card.isKnowledgeGap).toBe(true);
    expect(card.score).toBe(75);

    const warranty = turn(
      'Warranty kitni hai?',
      'Warranty yahan listed nahi hai, is liye main koi muddat confirm nahi kar sakta.',
    );
    expect(warranty.flags.declineInScope).toBe(true);
    expect(warranty.isKnowledgeGap).toBe(true);
  });

  it('English cannot/can\'t confirm/promise forms', () => {
    const warranty = turn(
      'How long is the warranty?',
      "A warranty isn't listed here, so I can't confirm any warranty period.",
    );
    expect(warranty.flags.declineInScope).toBe(true);
    expect(warranty.isKnowledgeGap).toBe(true);
    expect(warranty.gapReason).toBe('decline_in_scope');
    expect(warranty.score).toBe(75);

    const intl = turn(
      'International delivery hoti hai?',
      'International delivery is not listed here, so I cannot promise it — please confirm with the team.',
    );
    expect(intl.flags.declineInScope).toBe(true);
    expect(intl.isKnowledgeGap).toBe(true);
    expect(intl.score).toBe(75);

    const refund = turn(
      'Do you offer a money-back refund?',
      'A money-back refund policy is not listed here, so I cannot promise a refund — please confirm with the team.',
    );
    expect(refund.flags.declineInScope).toBe(true);
    expect(refund.isKnowledgeGap).toBe(true);
  });

  it('won\'t-invent forms (setup time, phone number)', () => {
    const setup = turn(
      'Setup mein kitna time lagta hai?',
      "Fair question — how long setup takes is not listed in the information here, so I won't invent a number of minutes.",
      'saas',
    );
    expect(setup.flags.decline).toBe(true);
    expect(setup.isKnowledgeGap).toBe(true);

    const phone = turn(
      'Phone number kya hai?',
      "A phone number is not listed here either, so I won't invent one — shall I connect you with the team?",
      'saas',
    );
    expect(phone.flags.declineInScope).toBe(true);
    expect(phone.isKnowledgeGap).toBe(true);
    expect(phone.score).toBe(75);
  });

  it('listed-features-mien-nahi form (saas feature decline)', () => {
    const s = turn(
      'Lead capture feature hai?',
      'Visitor ka number/email collect karne wala lead feature yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed features bata dun, ya demo mein team se confirm kar dein?',
      'saas',
    );
    expect(s.flags.declineInScope).toBe(true);
    expect(s.isKnowledgeGap).toBe(true);
    expect(s.score).toBe(75);
  });
});

describe('partial-helpful and unanchored cannot-promise stay non-decline', () => {
  it('main ask answered, side condition not listed', () => {
    const trial = turn(
      'Free trial hai?',
      'Ji, pehle try kar sakte hain — Free plan $0/month listed hai, pay kiye bina usi se shuru kar sakte hain. Card ki shart yahan listed nahi hai — signup par confirm kar dein.',
      'saas',
    );
    expect(trial.flags.decline).toBe(false);
    expect(trial.isKnowledgeGap).toBe(false);
    expect(trial.score).toBe(100);

    const trialEn = turn(
      'Is there a free trial?',
      'A 14-day free trial is listed, so you can try first. Card terms are not listed here — please confirm at signup.',
      'saas',
    );
    expect(trialEn.flags.decline).toBe(false);
    expect(trialEn.score).toBe(100);

    const size = turn(
      'XL size hai?',
      'XL size yahan listed nahi hai — listed sizes ye hain: S, M, L. In mein se jo size theek rahe, us ki price aur availability main bata dunga.',
    );
    expect(size.flags.decline).toBe(false);
    expect(size.isKnowledgeGap).toBe(false);
    expect(size.score).toBe(100);
  });

  it('cannot-promise without listed anchor (estimate given) is not decline', () => {
    const s = turn(
      'Christmas tak delivery ho jayegi?',
      'Delivery by a specific date is not guaranteed, so I cannot promise arrival by Christmas — the listed estimate is: 3-5 business days.',
    );
    expect(s.flags.decline).toBe(false);
    expect(s.isKnowledgeGap).toBe(false);
    expect(s.score).toBe(100);

    const lang = turn(
      'Arabic mein jawab de sakte ho?',
      'English aur Roman Urdu mein jawab de sakta hun. Baqi languages ka wada nahi kar sakta, is liye prices aur policies ke liye English ya Roman Urdu sab se safe hai.',
      'saas',
    );
    expect(lang.flags.decline).toBe(false);
    expect(lang.score).toBe(100);
  });

  it('guess-refusal forms unchanged; flag stays OFF by default', () => {
    const s = turn(
      'Shipping kitne din mein hoti hai?',
      'Shipping time yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    );
    expect(s.flags.declineInScope).toBe(true);
    expect(s.isKnowledgeGap).toBe(true);
    expect(s.score).toBe(75);
    expect(knowledgeQualityEnabled({})).toBe(false);
  });
});
