import { describe, it, expect } from 'vitest';
import {
  buildStarterOptions,
  buildSuggestedActions,
  type DerivedBusinessType,
} from '../derive';

// Phase 1 slice C equivalence: derive.ts now reads its starter /
// primary tables from the canonical capability config (core-types).
// Expected values below are the pre-adapter literals for every type,
// so any drift in the move fails here.

const EXPECTED_BASES: Record<DerivedBusinessType, string[]> = {
  pet: ['What are your best-selling products?', 'Which size should I choose?', 'How fast is shipping?', 'What is your return policy?'],
  beauty: ['Which shade or product suits my skin?', 'What ingredients does it contain?', 'How fast is shipping?', 'What is your return policy?'],
  home: ['What are the dimensions and materials?', 'How does delivery and assembly work?', 'What warranty applies?', 'What is your return policy?'],
  education: ['What courses do you offer?', 'How do I book counselling?', 'What are the fees and admission steps?', 'What are the class timings?'],
  services: ['What services do you offer?', 'How do I book an appointment?', 'Can I get a quote?', 'Which areas do you cover?'],
  ecommerce: ['What are your best-selling products?', 'How fast is shipping?', 'What is your return policy?', 'Do you have any discounts or deals?'],
  healthcare: ['What services do you offer?', 'How do I book an appointment?', 'Do you accept insurance?', 'What are your hours?'],
  restaurant: ['What is on your menu?', 'How do I make a reservation?', 'Do you have dietary or vegetarian options?', 'What are your hours?'],
  real_estate: ['What listings do you have available?', 'How do I book a showing?', 'What areas do you serve?', 'How do I get in touch?'],
  saas: ['What does your product do?', 'How much does it cost?', 'Is there a free trial or demo?', 'How do I get started?'],
  general: ['What do you offer?', 'How can I get started?', 'Do you have pricing or rates?', 'How do I contact you?'],
};

const EXPECTED_PRIMARY: Record<DerivedBusinessType, [string, string]> = {
  pet: ['Browse products', 'products'],
  beauty: ['Shade & skin help', 'products'],
  home: ['Dimensions & materials', 'products'],
  education: ['View courses', 'guidance'],
  services: ['Our services', 'guidance'],
  ecommerce: ['Browse products', 'products'],
  healthcare: ['Our services', 'guidance'],
  restaurant: ['View menu', 'guidance'],
  real_estate: ['Browse listings', 'products'],
  saas: ['What we do', 'guidance'],
  general: ['What we offer', 'guidance'],
};

describe('derive adapter equivalence (canonical capability tables)', () => {
  it('base starters identical for every derived type', () => {
    for (const type of Object.keys(EXPECTED_BASES) as DerivedBusinessType[]) {
      expect(buildStarterOptions(type, []), type).toEqual(EXPECTED_BASES[type]);
    }
  });

  it('topic starters identical, incl. clinic shipping/returns absence', () => {
    expect(buildStarterOptions('healthcare', ['shipping', 'returns', 'booking', 'insurance']))
      .toEqual([
        'How do I book an appointment?',
        'Do you accept insurance?',
        'What services do you offer?',
        'What are your hours?',
      ]);
    expect(buildStarterOptions('pet', ['booking', 'shipping']))
      .toEqual([
        'Which size should I choose?',
        'How fast is shipping?',
        'What are your best-selling products?',
        'What is your return policy?',
      ]);
    expect(buildStarterOptions('saas', ['pricing', 'booking']))
      .toEqual([
        'How much does it cost?',
        'How do I get started?',
        'What does your product do?',
        'Is there a free trial or demo?',
      ]);
  });

  it('primary action label/category identical for every type', () => {
    for (const type of Object.keys(EXPECTED_PRIMARY) as DerivedBusinessType[]) {
      const starters = buildStarterOptions(type, []);
      const actions = buildSuggestedActions(type, starters);
      expect(actions[0].label, type).toBe(EXPECTED_PRIMARY[type][0]);
      expect(actions[0].category, type).toBe(EXPECTED_PRIMARY[type][1]);
      expect(actions[0].payload, type).toBe(starters[0]);
    }
  });
});
