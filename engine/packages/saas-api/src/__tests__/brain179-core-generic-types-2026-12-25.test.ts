import { describe, it, expect } from 'vitest';
import { executePipeline } from '../orchestrator/pipeline';

/**
 * Brain179 class4 (2026-12-25 core-generic check): Spanish
 * clinic/bakery price replies carry no brain chips (EU intercept
 * returns none by design), so the pipeline stage fallback fills
 * them — those labels must follow the visitor's language on
 * clinic/bakery tenants too, not only SaaS (brain178). Payloads
 * stay English routing keys.
 */
describe('brain179 pipeline fallback chips on clinic/bakery tenants', () => {
  const stubBrain = (responseText: string) => async () => ({
    responseText,
    quickReplies: [],
    uiState: { buttons: [], suggestedActions: [] },
    suggestedOptions: [],
    cta: null,
    legacyMemory: { turns: [], topics: [], qualificationState: { completed: false, questionsAskedCount: 0 }, objections: [], persona: 'unknown', funnelStage: 'greeting', lastGoal: null, lastGoalStreak: 0 },
    ciResult: { isFallback: false },
  });
  const run = (message: string, reply: string, businessProfile: any) => executePipeline({
    message,
    sessionId: `s179-${Math.random()}`,
    tenantId: 't179',
    brainFunction: stubBrain(reply),
    businessProfile,
  } as any);
  const EN_CHIPS = ['How It Works', 'See Pricing', 'View Pricing', 'Book a Demo', 'Start Free', 'See Features', 'Check a price', 'How do I order?'];

  it('[clinic] spanish cleaning reply: fallback chips Spanish, English leak nahi', async () => {
    const out: any = await run(
      '¿Cuánto cuesta la limpieza dental?',
      'Estos son los precios indicados aquí: Dental Cleaning — $120; Deep Dental Cleaning — $200. ¿Cuál quiere ver?',
      { companyName: 'Bright Smile Dental', businessType: 'dental', industry: 'Healthcare' },
    );
    const labels = (out.quickReplies || []).map((c: any) => c.label);
    console.log('ES-CLINIC-PIPELINE =>', JSON.stringify(out.response), labels);
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) expect(EN_CHIPS).not.toContain(label);
    expect(labels.join(' ')).toMatch(/Cómo funciona|Ver precios|Reservar|Empezar gratis|Ver funciones|Cuánto cuesta/);
  });

  it('[bakery] spanish cake reply: fallback chips Spanish, English leak nahi', async () => {
    const out: any = await run(
      '¿Cuánto cuesta el pastel de chocolate?',
      'Estos son los precios indicados aquí: Chocolate Cake — $25; Chocolate Cake Slice — $6. ¿Cuál quiere ver?',
      { companyName: 'Sunrise Bakery', businessType: 'bakery', industry: 'Food' },
    );
    const labels = (out.quickReplies || []).map((c: any) => c.label);
    console.log('ES-BAKERY-PIPELINE =>', JSON.stringify(out.response), labels);
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) expect(EN_CHIPS).not.toContain(label);
    expect(labels.join(' ')).toMatch(/Cómo funciona|Ver precios|Reservar|Empezar gratis|Ver funciones|Cuánto cuesta/);
  });

  it('[clinic] arabic cleaning reply through pipeline: ek ؟, chips English nahi', async () => {
    const out: any = await run(
      'كم سعر تنظيف الأسنان؟',
      'توجد 2 منتجات مدرجة بهذا الاسم هنا: Dental Cleaning — $120.00; Deep Dental Cleaning — $200.00. أيها تقصد؟',
      { companyName: 'Bright Smile Dental', businessType: 'dental', industry: 'Healthcare' },
    );
    const labels = (out.quickReplies || []).map((c: any) => c.label);
    console.log('AR-CLINIC-PIPELINE =>', JSON.stringify(out.response), labels);
    expect(out.response).not.toContain('؟.');
    expect(out.response.trim()).toMatch(/؟$/);
    for (const label of labels) expect(EN_CHIPS).not.toContain(label);
  });
});
