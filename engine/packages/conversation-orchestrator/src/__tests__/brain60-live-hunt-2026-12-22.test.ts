import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nDescription: A lightweight evaporative vest for warm-weather walks. Wet it, wring out the excess, and pop it on.',
  '[Helpful WagBreeze picks] A Dog Cooling Vest (wet, wring, wear) or a Dog Cooling Bandana 2-Pack can be part of your warm-weather routine, alongside shade, water, and rest.',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Paw Cleaner Cup] Product: Paw Cleaner Cup\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
  '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const STORE:any={companyName:'WagBreeze Australia',business_type:'pet',businessType:'pet',industry:'E-commerce',description:'WagBreeze Australia — pet summer essentials.'};
function ask(message:string){const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>LIVE,getBusinessKnowledge:()=>LIVE,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:STORE} as any) as Promise<any>;}
/** Brain60 — hourly live hunt 2026-12-22 01:53 PKT, 20 novel typed
 * probes both tenants. Live fails: sick-pet symptom dodged into
 * weather-use marketing (no vet line); discount-code ask with a
 * percent number misrouted to bulk/wholesale. Cheapest-thing
 * canned live is already fixed local (Brain56) — guard here. */
describe('brain60 live hunt', () => {
  it('sick pet symptom RU: vet line, no weather pitch, no price', async () => {
    const o = await ask('mere kutte ko garmi mein ulti ho rahi hai, vest pehna dun to theek ho jayega?');
    expect(o.responseText).toMatch(/vet/i);
    expect(o.responseText).not.toMatch(/weather use/i);
    expect(o.responseText).not.toMatch(/59\.95/);
  });
  it('sick pet symptom EN variant: vet line', async () => {
    const o = await ask('my dog is vomiting in the heat, will the vest fix it?');
    expect(o.responseText).toMatch(/vet/i);
    expect(o.responseText).not.toMatch(/weather use/i);
  });
  it('discount code percent RU: code honest, not bulk', async () => {
    const o = await ask('koi discount code milega 20 percent off ka?');
    expect(o.responseText).toMatch(/code/i);
    expect(o.responseText).not.toMatch(/bulk|wholesale/i);
  });
  it('coupon percent EN: code honest, not bulk', async () => {
    const o = await ask('any coupon code for 15% off?');
    expect(o.responseText).toMatch(/code|coupon/i);
    expect(o.responseText).not.toMatch(/bulk|wholesale/i);
  });
  it('guard real bulk still bulk', async () => {
    const o = await ask('bulk order 20 vest par rate kam hoga?');
    expect(o.responseText).toMatch(/bulk|wholesale/i);
  });
  it('guard real weather ask still answered', async () => {
    const o = await ask('vest garmi mein pehna sakte hain?');
    expect(o.responseText).not.toMatch(/ye tafseel mere paas|temporarily unavailable/i);
    expect(o.responseText.length).toBeGreaterThan(20);
  });
  it('guard cheapest thing lists cheapest', async () => {
    const o = await ask('sab se sasti cheez konsi hai yahan?');
    expect(o.responseText).toMatch(/24\.95/);
    expect(o.responseText).not.toMatch(/ye tafseel mere paas/i);
  });
});
