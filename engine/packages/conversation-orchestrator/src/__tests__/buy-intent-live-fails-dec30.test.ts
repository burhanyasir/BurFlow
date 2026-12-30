import { describe, expect, it } from 'vitest';
import { buildProductOrderFlow, extractProductCards, isOrderIntent } from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';

const PET = { vertical: 'pet', ordering: true, pet: true, kind: 'pet-store' } as const;
// Live-shaped WagBreeze catalogue: single vest, bundle, bandana, mat.
const KB = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear | Price: AUD 59.95 | URL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle | Price: AUD 74.90 | URL: https://wagbreeze.store/products/cooling-vest-cooling-bandana-bundle',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack | Price: AUD 24.95 | URL: https://wagbreeze.store/products/cooling-bandana-2-pack',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat | Price: AUD 64.95 | URL: https://wagbreeze.store/products/xl-pet-cooling-mat',
  '[Shipping] Free shipping Australia-wide.',
].join('\n');
const flow = (message: string, extra: any = {}) =>
  buildProductOrderFlow({ message, cards: extractProductCards(KB, 12), knowledge: KB, capability: { ...PET }, ...extra });

describe('live fails 2026-12-30', () => {
  it('buy cooling vest -> exact vest A$59.95, not bundle', () => {
    const f = flow('buy cooling vest')!;
    console.log('BUY', f?.reply, f?.cards?.map(c=>c.title));
    expect(f).not.toBeNull();
    expect(f.reply).toContain('59.95');
    expect(f.reply).not.toContain('74.90');
    expect(f.cards[0].title).not.toMatch(/Bundle/);
  });
  it('buy for me inherits context', () => {
    const f = flow('buy for me', { history: ['buy cooling vest'] })!;
    console.log('BUYFORME', f?.reply);
    expect(f).not.toBeNull();
    expect(f.reply).toContain('59.95');
    expect(f.reply).not.toMatch(/sizing/i);
  });
  it('isOrderIntent buy variants', () => {
    for (const m of ['buy cooling vest','buy for me','buy it for me','purchase cooling vest','order cooling vest','get me the cooling vest','i will take the cooling vest'])
      expect(isOrderIntent(m), m).toBe(true);
  });
});

describe('appointment per-vertical + unseen variants', () => {
  it('commerce appointment typo -> order/human, only context card', () => {
    const f = flow('set a appoinment for me', { history: ['buy cooling vest'] })!;
    expect(f.reply).toMatch(/order/i);
    expect(f.reply).toMatch(/email or phone/i);
    expect(f.reply).not.toMatch(/don't have that/i);
    expect(f.cards.map(c=>c.title)).toEqual([expect.stringContaining('Cooling Vest —')]);
  });
  it('commerce appointment no context -> no irrelevant cards', () => {
    const f = flow('book an appointment please')!;
    expect(f.cards).toEqual([]);
    expect(f.reply).toMatch(/email or phone/i);
  });
  it('clinic appointment -> booking behind chat', () => {
    const f = buildProductOrderFlow({ message:'set an appointment for me', cards: extractProductCards(KB,12), knowledge:KB, capability:{vertical:'clinic', booking:true} as any })!;
    expect(f.reply).toMatch(/which service/i);
    expect(f.reply).toMatch(/phone or email/i);
  });
  it('unseen buy variants bind exact, not bundle/pack', () => {
    for (const [m,price] of [['purchase the cooling mat','64.95'],['get me a cooling bandana','24.95'],['order cooling vest bundle','74.90'],['buy it for me','59.95']] as const) {
      const f = flow(m, { history:['buy cooling vest'] })!;
      expect(f, m).not.toBeNull();
      expect(f.reply, m).toContain(price);
    }
  });
  it('negations/support still not buy', () => {
    for (const m of ['where is my order','not buying just looking','do you buy used vests','buying guide please'])
      expect(isOrderIntent(m), m).toBe(false);
  });
});

describe('brain sequence (live transcript shape)', () => {
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>KB,getBusinessKnowledge:()=>KB,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const mem=(turns:any[]=[]):any=>({turns,persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]});
  const ask=(message:string,turns:any[]=[]):any=>processConversationBrain({message,responseText:'',legacyMemory:mem(turns),tenantId:'wagbreeze',knowledgeBaseProvider:provider,businessProfile:{companyName:'WagBreeze',businessType:'Pet store'}} as any);
  it('buy cooling vest -> 59.95 not bundle; buy for me context; appointment no decline/cards', async () => {
    const a=await ask('buy cooling vest');
    console.log('BRAIN BUY',a.responseText,a.productCards?.map((c:any)=>c.title));
    expect(a.responseText).toContain('59.95'); expect(a.responseText).not.toContain('74.90');
    const hist=[{message:'buy cooling vest',response:a.responseText}];
    const b=await ask('buy for me',hist);
    console.log('BRAIN BUYFORME',b.responseText);
    expect(b.responseText).toContain('59.95'); expect(b.responseText).not.toMatch(/sizing help/i);
    const c=await ask('set a appoinment for me',hist);
    console.log('BRAIN APPT',c.responseText,c.productCards?.map((x:any)=>x.title));
    expect(c.responseText).not.toMatch(/don't have that/i);
    expect(c.responseText).toMatch(/email or phone/i);
    expect((c.productCards||[]).length).toBeLessThanOrEqual(1);
  }, 30000);
});

import { classifyRoute } from '../llm-first';
describe('llm-first routing (live bypass)', () => {
  it('buy/appointment-typo/human route exact capture-flow', () => {
    for (const m of ['buy cooling vest','buy for me','set a appoinment for me',"I'd like to talk to a human agent, please"])
      expect(classifyRoute(m), m).toEqual({route:'exact',reason:'capture-flow'});
  });
  it('general questions stay llm', () => {
    for (const m of ['what features do you offer?','how does it work?'])
      expect(classifyRoute(m).route, m).toBe('llm');
  });
});
