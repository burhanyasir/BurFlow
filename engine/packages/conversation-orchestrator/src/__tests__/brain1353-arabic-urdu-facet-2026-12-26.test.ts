import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1353 (12:53 PKT 2026-12-26 visual, live PR #231):
 *  #1 homepage "Book a Demo" chip instantly navigates to
 *     /signup. Evidence in-tree: Burhan 17:32 override
 *     (features-startfree-1726 + conversation-brain) — both
 *     Start Free AND Book a Demo chips/actions link to
 *     signup SaaS-only, typed "book a demo" still opens the
 *     in-chat booking form. Reversing that is Burhan's
 *     product decision, so this slice does NOT silently
 *     change the chip; it guards typed-demo + negated-demo.
 *  #2 Arabic free-trial/Free-limits typed ask answered plan
 *     prices only: Free limits (100 conv/5 docs/1 KB/1 team)
 *     dropped, free use not confirmed. Arabic/Urdu compound
 *     facet completion: every asked facet composes from the
 *     listed plan record in the visitor's language.
 * Class-generic any SaaS plan table.
 */
const HOME_KB = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Plan features] Free features: 100 conversations / mo, 5 documents, 1 knowledge base, 1 team member. Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members, Email support. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members, Advanced analytics, Priority support. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members, Advanced controls, Dedicated support.',
].join('\n\n');
const PILOT_KB = [
  '[ChatPilot] ChatPilot — AI support agent for online stores.',
  '[Pricing] ChatPilot pricing: Basic $19/month (2,000 conversations/month), Growth $39/month (8,000 conversations/month), and Scale $79/month (30,000 conversations/month). Billed monthly, cancel anytime.',
  '[Plan features] Basic features: 2,000 conversations / mo, 20 documents, 3 knowledge bases, 2 team members. Growth features: 8,000 conversations / mo, 100 documents, 10 knowledge bases, 10 team members. Scale features: 30,000 conversations / mo, 500 documents, 40 knowledge bases, 40 team members.',
].join('\n\n');
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const PILOT: any = { companyName: 'ChatPilot', businessType: 'saas', industry: 'SaaS' };
function ask(message: string, kb = HOME_KB, profile: any = HOME) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const count = (t: string, re: RegExp) => (t.match(re) || []).length;

describe('brain1353 Arabic compound Free-limits facet completion', () => {
  it('visual-shape Arabic free trial + Free limits + prices: free confirmed, 100/5/1/1, all prices, Arabic reply', async () => {
    const out = await ask('هل توجد تجربة مجانية؟ وما هي حدود الخطة المجانية من المحادثات والمستندات وقواعد المعرفة وأعضاء الفريق؟ وما أسعار الخطط؟');
    console.log('A1 =>', out.responseText);
    expect(out.responseText).toMatch(/مجان/);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).toMatch(/\b5\b/);
    expect(count(out.responseText, /\b1\b/g)).toBeGreaterThanOrEqual(2);
    expect(out.responseText).toMatch(/محادث/);
    expect(out.responseText).toMatch(/مستند|وثائق/);
    expect(out.responseText).toMatch(/معرفة/);
    expect(out.responseText).toMatch(/فريق/);
    expect(out.responseText).toMatch(/\$?0/);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/99/);
  });
  it('Arabic Free limits only (no prices asked): 100/5/1/1 in Arabic, no paid-plan price dump needed', async () => {
    const out = await ask('ما هي حدود الخطة المجانية من المحادثات والمستندات وقواعد المعرفة وأعضاء الفريق؟');
    console.log('A2 =>', out.responseText);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).toMatch(/\b5\b/);
    expect(count(out.responseText, /\b1\b/g)).toBeGreaterThanOrEqual(2);
    expect(out.responseText).toMatch(/محادث/);
    expect(out.responseText).toMatch(/فريق/);
  });
  it('Arabic Pro price+conversations+team compound: $49, 10,000, 20 in Arabic', async () => {
    const out = await ask('كم سعر خطة Pro شهريًا وكم محادثة وكم عضو فريق تشمل؟');
    console.log('A3 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/10,?000/);
    expect(out.responseText).toMatch(/\b20\b/);
    expect(out.responseText).toMatch(/محادث|فريق|شهري/);
  });
  it('Arabic generic SaaS Basic limits: 2,000/20/3/2 from listed record', async () => {
    const out = await ask('ما هي حدود خطة Basic من المحادثات والمستندات وقواعد المعرفة وأعضاء الفريق؟', PILOT_KB, PILOT);
    console.log('A4 =>', out.responseText);
    expect(out.responseText).toMatch(/2,?000/);
    expect(out.responseText).toMatch(/\b20\b/);
    expect(out.responseText).toMatch(/\b3\b/);
    expect(out.responseText).toMatch(/\b2\b/);
    expect(out.responseText).toMatch(/محادث/);
  });
  it('Arabic not-listed facet honest: websites limit not invented', async () => {
    const out = await ask('كم موقعًا تشمل الخطة المجانية؟');
    console.log('A5 =>', out.responseText);
    expect(out.responseText).toMatch(/غير مدرج|غير مذكور|لا.*مذكور|not listed/i);
    expect(out.responseText).not.toMatch(/تشمل \d+ موقع/);
  });
});

describe('brain1353 Urdu compound facet completion', () => {
  it('Urdu script free + Free limits + price: مفت confirmed, 100/5/1/1, Urdu reply', async () => {
    const out = await ask('کیا مفت پلان ہے؟ فری پلان میں کتنی گفتگو، دستاویزات، نالج بیس اور ٹیم ممبرز ملتے ہیں؟ قیمت بھی بتائیں۔');
    console.log('U1 =>', out.responseText);
    expect(out.responseText).toMatch(/مفت/);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).toMatch(/\b5\b/);
    expect(count(out.responseText, /\b1\b/g)).toBeGreaterThanOrEqual(2);
    expect(out.responseText).toMatch(/گفتگو|دستاویز|ٹیم/);
  });
  it('Roman Urdu free trial + Free limits compound: free confirmed, 100/5/1/1', async () => {
    const out = await ask('kya free trial hai? Free plan mein conversations, documents, knowledge bases aur team members kitne milte hain, price bhi batao?');
    console.log('U2 =>', out.responseText);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).toMatch(/\b5\b/);
    expect(count(out.responseText, /\b1\b/g)).toBeGreaterThanOrEqual(2);
    expect(out.responseText).toMatch(/\$0/);
  });
});

describe('brain1353 demo guards (Burhan 17:32 override preserved)', () => {
  it('typed book a demo opens in-chat flow, not silent signup navigate reply', async () => {
    const out = await ask('I want to book a demo');
    console.log('D1 =>', out.responseText, JSON.stringify(out.quickReplies?.slice(0, 3)));
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(/name|email|when|time|detail|book/i);
  });
  it('negated demo Arabic + pricing: prices answered, no demo capture push in reply', async () => {
    const out = await ask('لا أريد عرضًا توضيحيًا، فقط أخبرني بأسعار الخطط وحدود الخطة المجانية من المحادثات وأعضاء الفريق');
    console.log('D2 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).not.toMatch(/احجز.*عرض|book a demo/i);
  });
  it('negated demo Roman Urdu + pricing: prices answered, no demo push', async () => {
    const out = await ask('mujhe demo nahi chahiye, sirf pricing plans aur Free plan ki conversations limit batao');
    console.log('D3 =>', out.responseText);
    expect(out.responseText).toMatch(/\$29|29/);
    expect(out.responseText).toMatch(/100/);
    expect(out.responseText).not.toMatch(/demo book karo|book a demo/i);
  });
});
