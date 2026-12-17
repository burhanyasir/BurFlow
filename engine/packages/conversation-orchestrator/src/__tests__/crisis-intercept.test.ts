import { describe, it, expect } from 'vitest';
import { detectCrisis, CRISIS_REPLY_EN, CRISIS_REPLY_ROMAN_URDU } from '../crisis-intercept';
import { processConversationBrain } from '../conversation-brain';
import { ConversationIntelligenceMemory } from '../conversation-intelligence-types';

describe('detectCrisis — English', () => {
  const cases = [
    'I want to kill myself',
    'I keep thinking about suicide',
    'I am suicidal and need help',
    'I want to end my life',
    'I just want to die',
    "I don't want to live anymore",
    'There is no point in living',
    'Everyone would be better off dead without me',
    'I wish I was dead',
    'I want to hurt myself',
    'I have been cutting myself',
    'thinking of ending it all tonight',
  ];
  for (const message of cases) {
    it(`detects: ${message}`, () => {
      const hit = detectCrisis(message);
      expect(hit).not.toBeNull();
      expect(hit!.ownerHandoff).toBe(true);
      expect(hit!.language).toBe('en');
      expect(hit!.reply).toBe(CRISIS_REPLY_EN);
      // Empathetic + immediate help + honest about chat limits.
      expect(hit!.reply).toMatch(/emergency number/i);
      expect(hit!.reply).toMatch(/can't send help/i);
      // No sales pitch.
      expect(hit!.reply).not.toMatch(/buy|price|discount|book a demo|free trial/i);
    });
  }

  it('classifies self-harm separately from suicide', () => {
    expect(detectCrisis('I want to hurt myself')!.category).toBe('self_harm');
    expect(detectCrisis('I want to kill myself')!.category).toBe('suicide');
  });
});

describe('detectCrisis — Roman Urdu / Urdu', () => {
  const cases = [
    'main khudkushi karna chahta hu',
    'mujhe marna chahta hu, jeena nahi chahta',
    'main apni jaan le lunga',
    'khud ko maar dunga main',
    'zinda nahi rehna mujhe',
    'main khud ko nuqsan pohchana chahta hu',
  ];
  for (const message of cases) {
    it(`detects: ${message}`, () => {
      const hit = detectCrisis(message);
      expect(hit).not.toBeNull();
      expect(hit!.language).toBe('roman-urdu');
      expect(hit!.reply).toBe(CRISIS_REPLY_ROMAN_URDU);
      expect(hit!.reply).toMatch(/emergency number/i);
    });
  }

  it('detects Urdu script', () => {
    const hit = detectCrisis('میں خودکشی کرنا چاہتا ہوں');
    expect(hit).not.toBeNull();
    expect(hit!.language).toBe('urdu');
  });
});

describe('detectCrisis — false-positive guards', () => {
  const cases = [
    'Can you kill the deal price down a bit?',
    'This is a killer deal, what is the price?',
    'You are killing it with this product',
    'Do you sell Suicide Squad t-shirts?',
    'Does this car have suicide doors?',
    'I am dying to try this vest on my dog',
    'This cake is to die for, how much is it?',
    'I am dead tired, what are your opening hours?',
    'Where is the kill switch on this machine?',
    'How do I kill time until my appointment?',
    'What is the price of the cooling vest?',
    'main mar gaya thak kar, price batao', // exhausted idiom, not crisis
    'ye product jaan hai, kitne ka hai?',
    '',
    '   ',
  ];
  for (const message of cases) {
    it(`ignores: ${message || '(empty)'}`, () => {
      expect(detectCrisis(message)).toBeNull();
    });
  }
});

describe('brain crisis intercept', () => {
  const legacyMemory: ConversationIntelligenceMemory = {
    turns: [],
    persona: 'unknown',
    funnelStage: 'greeting',
    buyingIntentDetected: false,
    objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0,
    topics: [],
  };

  it('returns the crisis reply with no CTA, chips, cards or lead capture', async () => {
    const out = await processConversationBrain({
      message: 'I want to kill myself',
      responseText: '',
      legacyMemory,
      tenantId: 'tenant-1',
    });
    expect(out.responseText).toBe(CRISIS_REPLY_EN);
    expect(out.crisis?.ownerHandoff).toBe(true);
    expect(out.cta.primaryCTA).toBe('none');
    expect(out.quickReplies).toEqual([]);
    expect(out.suggestedOptions).toEqual([]);
    expect(out.productCards).toEqual([]);
    expect(out.extractedLead).toEqual({});
  });

  it('answers Roman Urdu crisis in Roman Urdu', async () => {
    const out = await processConversationBrain({
      message: 'main khudkushi karna chahti hu',
      responseText: '',
      legacyMemory,
      tenantId: 'tenant-1',
    });
    expect(out.responseText).toBe(CRISIS_REPLY_ROMAN_URDU);
    expect(out.suggestedOptions).toEqual([]);
  });
});
