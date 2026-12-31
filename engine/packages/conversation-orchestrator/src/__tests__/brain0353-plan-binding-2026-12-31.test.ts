import { describe, expect, it } from 'vitest';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Hourly 03:53 PKT 2026-12-31, residual shapes of the hunt-0253
 * wrong-entity class (exact live query already fixed in a01db3de):
 * - feature-first, subject second: "starter se zyada kya milta
 *   hai pro mein, aur pro ki price kya hai?" led with Starter
 *   (first-mention binding) + duplicated the Starter sentence.
 * - three named plans: only the first two were compared, the
 *   third plan silently dropped.
 * - plan price + plan feature: "pro ki price aur kitne team
 *   members" misbound to the company team-size facet and
 *   declined, though the KB lists Pro 20 team members;
 *   conversations half ignored entirely.
 */

const HOME_KB = [
  '[Pricing] Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  'Conversations per month: Free plan 100 conversations/month, Starter plan 3,000 conversations/month, Pro plan 10,000 conversations/month, Advanced plan 25,000 conversations/month.',
  'Team members: Free plan 1 team member, Starter plan 5 team members, Pro plan 20 team members, Advanced plan 50 team members.',
  'Knowledge bases per plan: Free 1, Starter 5, Pro 20, Advanced 50.',
  'Support tiers: Free community support, Starter email support, Pro priority support, Advanced dedicated support. Pro plan lists advanced analytics.',
].join('\n');

describe('subject plan wins over baseline mention order', () => {
  it('feature-first: starter se zyada kya milta hai pro mein + pro price -> Pro leads', () => {
    const out = completeCompoundAnswer(
      'starter se zyada kya milta hai pro mein, aur pro ki price kya hai?',
      'Starter plan ki listed price $29/month hai.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/^Pro plan ki listed price \$49\/month/);
    expect(out.text).toMatch(/farq \$20\/month/);
    expect(out.text).toMatch(/10,000 conversations/);
    // The wrong-plan sentence is not duplicated after the repair.
    expect(out.text.match(/Starter plan ki listed price/g)).toBeNull();
  });

  it('misspelled subject second: startar se zyada kya milta hai proo mein', () => {
    const out = completeCompoundAnswer(
      'startar se zyada kya milta hai proo mein, aur uski price kya hai?',
      'Starter plan ki listed price $29/month hai.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/^Pro plan ki listed price \$49\/month/);
    expect(out.text.match(/Starter plan ki listed price/g)).toBeNull();
  });

  it('reversed subject stays: starter price + pro se kam -> Starter leads', () => {
    const out = completeCompoundAnswer(
      'starter ki price kya hai monthly, aur pro se kam kya milta hai us mein?',
      'Pro plan ki listed price $49/month hai.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/^Starter plan ki listed price \$29\/month/);
    expect(out.text).toMatch(/Pro \$49\/month/);
    expect(out.text).toMatch(/farq \$20\/month/);
  });

  it('english: what do I get in Pro over Starter, and what does Pro cost?', () => {
    const out = completeCompoundAnswer(
      'What do I get in Pro over Starter, and what does Pro cost monthly?',
      'The Starter plan is listed at $29/month.',
      HOME_KB, 'en');
    expect(out.text).toMatch(/^The Pro plan is listed at \$49\/month/);
    expect(out.text).toMatch(/difference of \$20\/month/i);
    expect(out.text.match(/Starter plan is listed/g)).toBeNull();
  });

  it('cheaper-which: konsa sasta starter ya pro -> cheaper plan leads', () => {
    const out = completeCompoundAnswer(
      'konsa plan sasta hai starter ya pro, aur pro mein extra kya milta hai?',
      'Starter plan ki listed price $29/month hai.',
      HOME_KB, 'roman-urdu');
    expect(out.text.indexOf('$29')).toBeLessThan(out.text.indexOf('$49'));
    expect(out.text).toMatch(/10,000 conversations/);
    expect(out.text.match(/Starter plan ki listed price \$29\/month hai\./g)?.length ?? 0)
      .toBeLessThanOrEqual(1);
  });

  it('both prices: starter ki price aur pro ki bhi -> both, no duplicate tail', () => {
    const out = completeCompoundAnswer(
      'starter ki price batao aur pro ki bhi batao',
      'Starter plan ki listed price $29/month hai.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/\$29\/month/);
    expect(out.text).toMatch(/\$49\/month/);
    expect(out.text.match(/Starter plan ki listed price/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });

  it('three plans: free, starter aur pro farq -> all three compared, none dropped', () => {
    const out = completeCompoundAnswer(
      'free, starter aur pro mein farq kya hai?',
      'Plans ye hain: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/Free plan — \$0\/month/);
    expect(out.text).toMatch(/Starter plan — \$29\/month/);
    expect(out.text).toMatch(/Pro plan — \$49\/month/);
    expect(out.text).toMatch(/10,000 conversations/);
    expect(out.text).not.toMatch(/Plans ye hain/);
  });

  it('guard: complete two-plan comparison untouched', () => {
    const reply = 'Pro plan ki listed price $49/month hai, Starter $29/month hai — farq $20/month hai. Pro mein 10,000 conversations/month listed hain, Starter mein 3,000 conversations/month.';
    const out = completeCompoundAnswer(
      'starter se zyada kya milta hai pro mein, aur pro ki price kya hai?',
      reply, HOME_KB, 'roman-urdu');
    expect(out.text).toBe(reply);
    expect(out.repaired).toEqual([]);
  });
});

describe('plan price + plan feature second half', () => {
  it('pro price + kitne team members -> KB value, not company team-size decline', () => {
    const out = completeCompoundAnswer(
      'pro ki price kya hai aur us mein kitne team members milte hain?',
      'Pro plan ki listed price $49/month hai.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/\$49\/month/);
    expect(out.text).toMatch(/20 team members/);
    expect(out.text).not.toMatch(/Team\/staff ki tadaad yahan listed nahi/);
  });

  it('advanced price + kitni conversations -> KB value appended', () => {
    const out = completeCompoundAnswer(
      'advanced ki price batao aur us mein kitni conversations milti hain monthly?',
      'Advanced plan ki listed price $99/month hai.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/\$99\/month/);
    expect(out.text).toMatch(/25,000 conversations/);
  });

  it('feature first, price second: pro mein kitne team members aur price', () => {
    const out = completeCompoundAnswer(
      'pro mein kitne team members hain aur price kya hai uski?',
      'Pro plan ki listed price $49/month hai.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/20 team members/);
    expect(out.text).not.toMatch(/listed nahi/);
  });

  it('english: Pro cost and how many seats -> KB value', () => {
    const out = completeCompoundAnswer(
      'What does Pro cost monthly and how many team members are included?',
      'The Pro plan is listed at $49/month.',
      HOME_KB, 'en');
    expect(out.text).toMatch(/20 team members/);
    expect(out.text).not.toMatch(/not listed/i);
  });

  it('attr not in KB: honest decline by plan+attr name, no invention', () => {
    const kb = '[Pricing] Plans: Starter $29/month, Pro $49/month.';
    const out = completeCompoundAnswer(
      'pro ki price kya hai aur us mein kitne team members milte hain?',
      'Pro plan ki listed price $49/month hai.',
      kb, 'roman-urdu');
    expect(out.text).toMatch(/\$49\/month/);
    expect(out.text).toMatch(/Pro plan ke team members yahan listed nahi/);
    expect(out.text).not.toMatch(/\d+ team members/);
  });

  it('guard: company team-size ask without a plan still declines honestly', () => {
    const out = completeCompoundAnswer(
      'company mein kitne engineers hain aur founding year kya hai?',
      'Plans ye hain: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/engineers ki tadaad yahan listed nahi/);
    expect(out.text).not.toMatch(/20 team members/);
  });

  it('guard: reply already stating the attr is untouched', () => {
    const reply = 'Pro plan ki listed price $49/month hai aur us mein 20 team members listed hain.';
    const out = completeCompoundAnswer(
      'pro ki price kya hai aur us mein kitne team members milte hain?',
      reply, HOME_KB, 'roman-urdu');
    expect(out.text).toBe(reply);
  });
});
