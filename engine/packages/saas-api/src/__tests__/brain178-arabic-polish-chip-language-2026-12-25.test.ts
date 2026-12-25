import { describe, it, expect } from 'vitest';
import { composeResponse } from '../orchestrator/response-composer';
import { createInitialState } from '../orchestrator/state-manager';
import { executePipeline } from '../orchestrator/pipeline';

/**
 * Brain178 (VM visual 2026-12-25 11:44 PKT, live PR #221):
 * 1. Arabic reply shipped "…أحجز لك عرضًا تجريبيًا؟." — the
 *    composer's ASCII-only terminal check appended "." after ؟,
 *    and a price glued to an Arabic word ("هو$49") read as one
 *    token. Composer now treats ؟/۔ as terminal and keeps the
 *    space before a price.
 * 2. Spanish reply carried the English pipeline fallback chip
 *    "How It Works" (EU intercept returns no brain chips, so the
 *    stage fallback fills them). Fallback labels now follow the
 *    visitor's language; payloads stay English routing keys.
 */
const policy: any = {};
const compose = (text: string) =>
  composeResponse(text, createInitialState('s178', 't178', policy), '').text;

describe('brain178 composer arabic/urdu polish', () => {
  it('arabic Pro price: no appended period after ؟, space kept', () => {
    const out = compose('سعر خطة Pro هو $49/month. هل تريد معرفة شيء آخر — أم أحجز لك عرضًا تجريبيًا؟');
    console.log('AR-COMPOSE =>', JSON.stringify(out));
    expect(out).toContain('هو $49');
    expect(out).not.toContain('؟.');
    expect(out.trim()).toMatch(/؟$/);
  });
  it('glued arabic price gets its space back', () => {
    expect(compose('سعر خطة Pro هو$49/month.')).toContain('هو $49');
    expect(compose('سعر السترة هوA$59.95.')).toContain('هو A$59.95');
  });
  it('urdu terminal ۔ gets no appended period', () => {
    const out = compose('Dog Cooling Vest Australia کی قیمت A$59.95 ہے۔');
    console.log('UR-COMPOSE =>', JSON.stringify(out));
    expect(out).not.toContain('۔.');
    expect(out.trim()).toMatch(/۔$/);
  });
  it('english terminal behaviour unchanged', () => {
    expect(compose('The automation engine works')).toMatch(/\.$/);
    expect(compose('Are you sure?')).toBe('Are you sure?');
  });
});

describe('brain178 pipeline fallback chips follow visitor language', () => {
  const stubBrain = (responseText: string) => async () => ({
    responseText,
    quickReplies: [],
    uiState: { buttons: [], suggestedActions: [] },
    suggestedOptions: [],
    cta: null,
    legacyMemory: { turns: [], topics: [], qualificationState: { completed: false, questionsAskedCount: 0 }, objections: [], persona: 'unknown', funnelStage: 'greeting', lastGoal: null, lastGoalStreak: 0 },
    ciResult: { isFallback: false },
  });
  const run = (message: string, reply: string) => executePipeline({
    message,
    sessionId: `s178-${Math.random()}`,
    tenantId: 't178',
    brainFunction: stubBrain(reply),
    businessProfile: { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' },
  } as any);

  it('spanish turn: fallback chips in Spanish, no English chip', async () => {
    const out: any = await run(
      '¿Cuánto cuesta el plan Pro al mes?',
      'El plan Pro cuesta $49/mes, según los precios indicados aquí. ¿Quiere ayuda para elegir o una demostración?',
    );
    const labels = (out.quickReplies || []).map((c: any) => c.label);
    console.log('ES-PIPELINE =>', JSON.stringify(out.response), labels);
    expect(labels.length).toBeGreaterThan(0);
    expect(labels).not.toContain('How It Works');
    expect(labels.join(' ')).toMatch(/Cómo funciona|Ver precios|Reservar una demo|Empezar gratis/);
  });
  it('arabic turn through pipeline: single ؟, space before price', async () => {
    const out: any = await run(
      'ما سعر خطة برو؟',
      'سعر خطة Pro هو $49/month. هل تريد معرفة شيء آخر — أم أحجز لك عرضًا تجريبيًا؟',
    );
    const labels = (out.quickReplies || []).map((c: any) => c.label);
    console.log('AR-PIPELINE =>', JSON.stringify(out.response), labels);
    expect(out.response).toContain('هو $49');
    expect(out.response).not.toContain('؟.');
    expect(labels).not.toContain('How It Works');
  });
  it('english turn: fallback chips stay English', async () => {
    const out: any = await run('How much is the Pro plan?', 'Pro is $49/month.');
    const labels = (out.quickReplies || []).map((c: any) => c.label);
    console.log('EN-PIPELINE =>', labels);
    expect(labels.join(' ')).toMatch(/Pricing|Demo|Features|How It Works/);
  });
});
