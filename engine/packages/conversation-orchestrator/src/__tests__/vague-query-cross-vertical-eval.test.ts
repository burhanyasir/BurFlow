import { describe, expect, it } from 'vitest';
import { dynamicChips, vagueBestProductReply } from '../advanced-sales';

// Class-level eval (Burhan 2026-12-17): the homepage bugs — vague
// "best product" matching an irrelevant chunk, thin/generic chips,
// empty replies — must not recur on ANY customer tenant/vertical.
// Fixtures: WagBreeze (pet ecommerce), BurFlow homepage (SaaS),
// clinic (third vertical), plus restaurant/education spot checks.
const FIXTURES = [
  {
    name: 'WagBreeze pet ecommerce',
    capability: { vertical: 'pet', ordering: true, pet: true, kind: 'pet-store' },
    kb: 'Cooling vest A$59.95. 2-pack A$99.95. Free shipping Australia-wide.',
    expectReply: /dog or a cat/,
    forbidReply: /\$49\/month|book a demo|FAQ|PDF/i,
    forbidChips: /start free|book a demo|pricing plans/i,
  },
  {
    name: 'BurFlow homepage SaaS',
    capability: { vertical: 'saas', trialDemo: true, kind: 'saas' },
    kb: 'Free $0 Starter $29 Pro $49 Advanced $99. Products to generate FAQs are text-based PDFs.',
    expectReply: /Pro plan \(\$49\/month\)/,
    forbidReply: /dog or a cat|delivery|return policy|FAQ|PDF/i,
    forbidChips: /delivery|return policy|best sellers/i,
  },
  {
    name: 'clinic',
    capability: { vertical: 'clinic', booking: true, kind: 'service' },
    kb: 'General checkup, dental cleaning. Open Mon-Sat.',
    expectReply: /appointment/,
    forbidReply: /\$49|shipping|delivery|best sellers/i,
    forbidChips: /shipping|start free|best sellers/i,
  },
  {
    name: 'restaurant',
    capability: { vertical: 'restaurant', booking: true, menu: true, kind: 'service' },
    kb: 'Menu: burgers, salads. Reservations open.',
    expectReply: /menu|dish/,
    forbidReply: /\$49|shipping|book a demo/i,
    forbidChips: /start free|book a demo/i,
  },
  {
    name: 'education',
    capability: { vertical: 'education', booking: true, courses: true, kind: 'service' },
    kb: 'Courses: English, maths. Counselling available.',
    expectReply: /course/,
    forbidReply: /\$49|shipping|best sellers/i,
    forbidChips: /shipping|start free/i,
  },
] as const;

describe('vague-query class eval across verticals', () => {
  for (const f of FIXTURES) {
    it(`${f.name}: "Best product" grounded, chips >=3 vertical-clean`, () => {
      for (const q of ['Best product', 'What is your best product?', 'best one']) {
        const reply = vagueBestProductReply(q, f.capability as any, f.kb);
        expect(reply, q).toBeTruthy();
        expect(reply!.trim().length).toBeGreaterThan(20);
        expect(reply).toMatch(f.expectReply);
        expect(reply).not.toMatch(f.forbidReply);
      }
      const chips = dynamicChips({
        message: 'Best product',
        history: ['What are your pricing plans?', 'I want to book a demo', 'How much is shipping?'],
        capability: f.capability as any,
      });
      expect(chips.length).toBeGreaterThanOrEqual(3);
      expect(chips.map((c) => `${c.label} ${c.payload}`).join(' ')).not.toMatch(f.forbidChips);
    });
  }
});
