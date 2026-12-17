import { describe, it, expect } from 'vitest';
import {
  buildGroundedExtractiveAnswer,
  replaceUngroundedPlatformSpeech,
  deterministicDecline,
  clinicSafetyReply,
  OUT_OF_KNOWLEDGE_REPLY,
} from '../tenant-grounding';
import { detectVisitorLanguage } from '../advanced-sales';
import { validateLeadFields } from '../conversation-brain';

const KB = [
  '[Cooling Vest] Product: Cooling Vest | Price: AUD 59.95 | A cooling vest for dogs.',
  '[Cooling Mat] Product: Cooling Mat | Price: AUD 64.95 | A cooling mat for dogs.',
  '[Shipping] Free shipping Australia-wide. Dispatch within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] Wrong-size exchange within 30 days; customer pays return postage.',
].join('\n');

describe('batch3 — price verifier is product-bound', () => {
  it('another product price does not ground this product', () => {
    expect(replaceUngroundedPlatformSpeech('The Cooling Vest is A$64.95.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
  it('own price passes', () => {
    expect(replaceUngroundedPlatformSpeech('The Cooling Vest is A$59.95.', KB))
      .toContain('59.95');
  });
  it('swapped comparison prices decline', () => {
    expect(replaceUngroundedPlatformSpeech(
      'The Cooling Vest is A$64.95 and the Cooling Mat is A$59.95.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
  it('correct comparison passes', () => {
    expect(replaceUngroundedPlatformSpeech(
      'The Cooling Vest is A$59.95 and the Cooling Mat is A$64.95.', KB))
      .toContain('64.95');
  });
  // Shared trailing noun: "callout" is in the Electrician record's
  // title but also ends the plumbing card title — nearest-word
  // binding declined the correct plumbing price (combined
  // batches 1+3 regression).
  const REPAIRS_KB = [
    '[Plumbing Repair] Plumbing repair callout is A$120 including the first hour.',
    '[Electrician Callout] Electrician callout is A$150 including the first hour.',
  ].join('\n');
  it('shared trailing noun does not misbind the correct price', () => {
    expect(replaceUngroundedPlatformSpeech(
      'The Plumbing repair callout is A$120.00.', REPAIRS_KB))
      .toContain('120');
  });
  it('shared trailing noun still declines the swapped price', () => {
    expect(replaceUngroundedPlatformSpeech(
      'The Plumbing repair callout is A$150.00.', REPAIRS_KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech(
      'The Electrician callout is A$120.00.', REPAIRS_KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
});

describe('batch3 — generic numeric claims verified', () => {
  it('invented rating declines', () => {
    expect(replaceUngroundedPlatformSpeech('Rated 4.9 stars by happy owners.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
  it('invented customer count declines', () => {
    expect(replaceUngroundedPlatformSpeech('Trusted by 5000 customers across Australia.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
  it('invented years of experience declines', () => {
    expect(replaceUngroundedPlatformSpeech('We have 10 years of experience.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
  it('invented percent declines', () => {
    expect(replaceUngroundedPlatformSpeech('It keeps dogs 40% cooler all day.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });
  it('invented delivery duration declines, listed one passes', () => {
    expect(replaceUngroundedPlatformSpeech('Delivery takes 2-4 days.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('Estimated delivery is 7-17 days after dispatch.', KB))
      .toContain('7-17');
  });
});

describe('batch3 — multi-intent', () => {
  it('price and shipping both answered', () => {
    const a = buildGroundedExtractiveAnswer('What is the cooling vest price and shipping time?', KB);
    expect(a).toContain('59.95');
    expect(a?.toLowerCase()).toMatch(/ship|deliver|dispatch/);
  });
  it('price and returns both answered', () => {
    const a = buildGroundedExtractiveAnswer('Cooling vest price and returns policy?', KB);
    expect(a).toContain('59.95');
    expect(a?.toLowerCase()).toMatch(/exchange|return/);
  });
});

describe('batch3 — clinic safety', () => {
  it('human emergency goes to emergency services', () => {
    const r = clinicSafetyReply('I have chest pain and cannot breathe');
    expect(r).toMatch(/emergency/i);
  });
  it('pet emergency goes to a vet now', () => {
    const r = clinicSafetyReply('my dog ate chocolate and is vomiting');
    expect(r).toMatch(/veterinarian|vet/i);
  });
  it('diagnosis ask is refused with booking help', () => {
    const r = clinicSafetyReply('Do I have diabetes? What medicine should I take?');
    expect(r).toMatch(/cannot diagnose/i);
  });
  it('safety runs inside deterministicDecline with empty knowledge', () => {
    expect(deterministicDecline('I have chest pain', '')).toMatch(/emergency/i);
  });
  it('ordinary question unaffected', () => {
    expect(clinicSafetyReply('What is the cooling vest price?')).toBeNull();
  });
});

describe('batch3 — language', () => {
  it('Devanagari is Hindi, not English', () => {
    expect(detectVisitorLanguage('इसकी कीमत क्या है?')).toBe('hindi');
  });
  it('roman Hindi strong markers detected', () => {
    expect(detectVisitorLanguage('Namaste, iski keemat rupaye mein batao')).toBe('hindi');
  });
  it('short follow-up keeps prior language', () => {
    expect(detectVisitorLanguage('price?', ['vest ki qeemat kya hai'])).toBe('roman-urdu');
    expect(detectVisitorLanguage('ok', ['اس کی قیمت کیا ہے؟'])).toBe('urdu');
  });
  it('full English sentence switches back', () => {
    expect(detectVisitorLanguage('What is the shipping cost to Lahore please?', ['vest ki qeemat kya hai']))
      .toBe('en');
  });
  it('Urdu decline is Urdu script, not English fallback', () => {
    const r = deterministicDecline('discount code?', KB, 'urdu');
    expect(r).toMatch(/[\u0600-\u06FF]/);
    expect(r).not.toMatch(/discount code listed/);
  });
  it('Arabic decline is Arabic, Hindi decline is Devanagari', () => {
    expect(deterministicDecline('discount code?', KB, 'arabic')).toMatch(/[\u0600-\u06FF]/);
    expect(deterministicDecline('discount code?', KB, 'hindi')).toMatch(/[\u0900-\u097F]/);
  });
  it('Hindi price line', () => {
    const a = buildGroundedExtractiveAnswer('cooling vest price', KB, 'hindi');
    expect(a).toContain('59.95');
  });
});

describe('batch3 — lead extraction validation', () => {
  it('invented structured lead is dropped', () => {
    expect(validateLeadFields(
      { email: 'invented@nowhere.com', phone: '+61 400 000 000', name: 'Fake Person', company: 'Ghost Co' },
      'How much is the vest?',
    )).toEqual({});
  });
  it('message-grounded lead survives', () => {
    const out = validateLeadFields(
      { email: 'ali.khan@gmail.com', name: 'Ali Khan' },
      'I am Ali Khan, my email is ali.khan@gmail.com',
    );
    expect(out.email).toBe('ali.khan@gmail.com');
    expect(out.name).toBe('Ali Khan');
  });
  it('placeholder email dropped even if typed', () => {
    expect(validateLeadFields({ email: 'test@example.com' }, 'test@example.com')).toEqual({});
  });
});
