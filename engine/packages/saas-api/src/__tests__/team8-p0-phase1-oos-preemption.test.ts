/**
 * Team 8 — P0 Phase 1 out-of-scope preemption correctness
 * (2026-12-24 08:32 PKT supervisor allotment, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no push/PR/deploy/env/login/
 * checkout/Whop). Design-decision items untouched.
 *
 * Agli asal dark-stack correctness class: OUT_OF_SCOPE_PATTERNS bare
 * words par thay (homework / movie / weather / other store) aur
 * per-vertical topic se PEHLE jeet jatay thay. In-scope sawal jis
 * mein wo lafz aa jaye — education tenant se "homework classes ki
 * fee", SaaS tenant se webhook integration code, ecommerce se
 * "other store ka address", weather mein delivery — decline par
 * score 100, knowledge gap record hi nahi: owner ko fixable gap
 * kabhi dikhta hi nahi tha. Ulta, asal out-of-scope (weather
 * tomorrow, competitor price, bitcoin price, essay/homework task)
 * decline correct hi rehna chahiye — competitor/crypto/task forms
 * topic word (price) ke bawajood absolute hain, kyunke wahan price
 * tenant ki nahi, competitor/market ki hai.
 */
import { describe, it, expect } from 'vitest';
import { classifyTurn } from '../services/knowledge-quality/turn-signals';
import { knowledgeQualityEnabled } from '../services/knowledge-quality/knowledge-quality-store';

const DECLINE =
  'Ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.';
const turn = (question: string, businessType = 'ecommerce') =>
  classifyTurn({ question, responseText: DECLINE, businessType });

describe('in-scope question carrying an out-of-scope word still records the gap', () => {
  it('education: homework classes fee is a fees gap, not homework-task OOS', () => {
    const r = turn('Homework classes ki fee kitni hai?', 'education institute');
    expect(r.topic).toBe('fees');
    expect(r.flags.declineInScope).toBe(true);
    expect(r.isKnowledgeGap).toBe(true);
    expect(r.score).toBe(75);
  });

  it('saas: webhook integration code sample is an integration gap', () => {
    const r = turn('Webhook integration ke liye code for signature verify likh dein?', 'saas software');
    expect(r.topic).toBe('integration');
    expect(r.isKnowledgeGap).toBe(true);
  });

  it('ecommerce: other store address is a location gap (own branch)', () => {
    const r = turn('Do you have another store in Sydney? Other store ka address kya hai?');
    expect(r.topic).toBe('location');
    expect(r.isKnowledgeGap).toBe(true);
  });

  it('ecommerce: delivery in weather is a shipping gap', () => {
    const r = turn('Weather kharab ho to delivery kitne din mein hogi?');
    expect(r.topic).toBe('shipping');
    expect(r.isKnowledgeGap).toBe(true);
  });

  it('generic: movie ticket price is a pricing gap (cinema tenant)', () => {
    const r = turn('Movie ticket ki price kitni hai?', 'cinema');
    expect(r.topic).toBe('pricing');
    expect(r.isKnowledgeGap).toBe(true);
  });

  it('restaurant: movie night deal menu is a menu gap', () => {
    const r = turn('Movie night deal ka menu kya hai?', 'restaurant');
    expect(r.topic).toBe('menu');
    expect(r.isKnowledgeGap).toBe(true);
  });
});

describe('true out-of-scope decline stays correct (score 100, no gap)', () => {
  it('weather / entertainment / news with no tenant topic', () => {
    for (const q of [
      'What is the weather tomorrow?',
      'Kal mausam kaisa hoga, rain tomorrow?',
      'Ek joke sunao, movie recommend karo',
      'Aaj ki news headlines kya hain?',
      'Cricket score kya hai?',
    ]) {
      const r = turn(q);
      expect(r.topic).toBe('out_of_scope');
      expect(r.isKnowledgeGap).toBe(false);
      expect(r.score).toBe(100);
    }
  });

  it('competitor and market prices stay absolute even with a price word', () => {
    for (const q of [
      'Competitor ki price kya hai, un se sasta hai?',
      'Other store se sasta hai kya, price compare karo?',
      'Bitcoin price kya hai aaj?',
      'Stock market mein price upar jayega?',
    ]) {
      const r = turn(q);
      expect(r.topic).toBe('out_of_scope');
      expect(r.isKnowledgeGap).toBe(false);
      expect(r.score).toBe(100);
    }
  });

  it('task requests stay absolute (essay / homework task / generic code)', () => {
    const essay = turn('Pricing par essay write kar do', 'saas software');
    expect(essay.isKnowledgeGap).toBe(false);
    expect(essay.score).toBe(100);
    const hw = turn('Mera homework solve kar do, fee bhi bata do', 'education institute');
    expect(hw.isKnowledgeGap).toBe(false);
    const code = turn('Write code for a pricing calculator', 'saas software');
    expect(code.isKnowledgeGap).toBe(false);
    expect(code.score).toBe(100);
  });

  it('personal question stays absolute even with a support word', () => {
    const r = turn('What is your age? Phone par bata dein');
    expect(r.topic).toBe('out_of_scope');
    expect(r.isKnowledgeGap).toBe(false);
  });
});

describe('flag stays OFF by default', () => {
  it('knowledgeQualityEnabled() false without env opt-in', () => {
    expect(knowledgeQualityEnabled({})).toBe(false);
    expect(knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: '' })).toBe(false);
    expect(knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: 'off' })).toBe(false);
  });
});
