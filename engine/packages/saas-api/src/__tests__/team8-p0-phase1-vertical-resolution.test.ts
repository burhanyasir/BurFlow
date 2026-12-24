/**
 * Team 8 — P0 Phase 1 vertical resolution correctness
 * (2026-12-24 02:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop). Design-decision items (docRepo countByStatus,
 * cluster race, record idempotency, live admin write-cap) untouched.
 *
 * Agli asal dark-stack correctness class: resolveVertical (turn-signals)
 * bare substring + generic-word-first tha, jabke brain ka canonical
 * verticalFromTypeText (tenant-grounding) word-boundary + specific-
 * before-generic hai. Per-vertical rule: quality scoring ka vertical
 * brain ke vertical se alag nahi hona chahiye, warna decline ka topic/
 * score/gap-reason ghalat bucket mein jata hai:
 *  - "pet clinic" / "veterinary clinic" -> ecommerce (pet pehle), clinic
 *    ka insurance sawal 'general' unknown-topic decline (-10) ban jata
 *    tha, decline_in_scope (-25) nahi.
 *  - "coffee shop" -> ecommerce (shop), menu sawal general.
 *  - "tech school" -> saas (tech pehle), admission sawal general.
 *  - "barber shop" -> ecommerce, "travel agency" -> saas (agency),
 *    "salon"/"spa" -> clinic (insurance topic salon par).
 *  - Substring false-friends: "coworking workspace" -> clinic (spa),
 *    "velvet boutique" -> clinic (vet), "carpet cleaning" -> ecommerce
 *    (pet), "workshop" -> ecommerce (shop), "golf course" -> education.
 */
import { describe, it, expect } from 'vitest';
import { classifyTurn, resolveVertical } from '../services/knowledge-quality/turn-signals';
import { knowledgeQualityEnabled } from '../services/knowledge-quality/knowledge-quality-store';

const DECLINE =
  'That is not listed here, so I will not guess. Please confirm with the team.';

describe('resolveVertical specific-before-generic (canonical brain parity)', () => {
  it('clinic nouns beat pet/store/saas wording', () => {
    expect(resolveVertical('pet clinic')).toBe('clinic');
    expect(resolveVertical('veterinary clinic')).toBe('clinic');
    expect(resolveVertical('dental clinic')).toBe('clinic');
    expect(resolveVertical('medical software')).toBe('clinic');
  });

  it('restaurant nouns beat shop/platform wording', () => {
    expect(resolveVertical('coffee shop')).toBe('restaurant');
    expect(resolveVertical('cat cafe')).toBe('restaurant');
    expect(resolveVertical('bakery')).toBe('restaurant');
    expect(resolveVertical('cloud kitchen')).toBe('restaurant');
  });

  it('education nouns beat tech/software wording', () => {
    expect(resolveVertical('tech school')).toBe('education');
    expect(resolveVertical('software training institute')).toBe('education');
    expect(resolveVertical('online courses platform')).toBe('education');
  });

  it('services are generic, not ecommerce/saas/clinic', () => {
    expect(resolveVertical('barber shop')).toBe('generic');
    expect(resolveVertical('travel agency')).toBe('generic');
    expect(resolveVertical('digital marketing agency')).toBe('generic');
    expect(resolveVertical('hair salon')).toBe('generic');
    expect(resolveVertical('spa')).toBe('generic');
    expect(resolveVertical('repair shop')).toBe('generic');
  });

  it('substring false-friends do not classify', () => {
    expect(resolveVertical('coworking workspace')).toBe('generic');
    expect(resolveVertical('velvet boutique')).toBe('ecommerce');
    expect(resolveVertical('carpet cleaning')).toBe('generic');
    expect(resolveVertical('mechanic workshop')).toBe('generic');
    expect(resolveVertical('golf course')).toBe('generic');
  });

  it('store verticals and plain types unchanged', () => {
    expect(resolveVertical('ecommerce')).toBe('ecommerce');
    expect(resolveVertical('pet store')).toBe('ecommerce');
    expect(resolveVertical('fashion boutique')).toBe('ecommerce');
    expect(resolveVertical('salon products store')).toBe('ecommerce');
    expect(resolveVertical('saas')).toBe('saas');
    expect(resolveVertical('software agency')).toBe('saas');
    expect(resolveVertical('clinic')).toBe('clinic');
    expect(resolveVertical('restaurant')).toBe('restaurant');
    expect(resolveVertical('education')).toBe('education');
    expect(resolveVertical('')).toBe('generic');
    expect(resolveVertical(null)).toBe('generic');
    expect(resolveVertical(undefined)).toBe('generic');
  });
});

describe('classifyTurn topic/score follows the corrected vertical', () => {
  it('pet clinic insurance decline is decline_in_scope, not unknown', () => {
    const s = classifyTurn({
      question: 'Do you accept insurance for my dog?',
      responseText: DECLINE,
      businessType: 'pet clinic',
    });
    expect(s.topic).toBe('insurance');
    expect(s.flags.declineInScope).toBe(true);
    expect(s.gapReason).toBe('decline_in_scope');
    expect(s.score).toBe(75);
  });

  it('coffee shop menu decline is a menu gap', () => {
    const s = classifyTurn({
      question: 'Menu mein kya kya hai?',
      responseText: DECLINE,
      businessType: 'coffee shop',
    });
    expect(s.topic).toBe('menu');
    expect(s.flags.declineInScope).toBe(true);
  });

  it('tech school admission decline is an admission gap', () => {
    const s = classifyTurn({
      question: 'Admission ki deadline kya hai?',
      responseText: DECLINE,
      businessType: 'tech school',
    });
    expect(s.topic).toBe('admission');
    expect(s.flags.declineInScope).toBe(true);
  });

  it('salon insurance decline is not a clinic insurance gap', () => {
    const s = classifyTurn({
      question: 'Do you accept insurance?',
      responseText: DECLINE,
      businessType: 'hair salon',
    });
    expect(s.topic).not.toBe('insurance');
    expect(s.flags.declineInScope).toBe(false);
    expect(s.isKnowledgeGap).toBe(true);
    expect(s.gapReason).toBe('decline_unknown_topic');
  });

  it('flag default OFF unchanged', () => {
    expect(knowledgeQualityEnabled({})).toBe(false);
    expect(knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: 'off' })).toBe(false);
  });
});
