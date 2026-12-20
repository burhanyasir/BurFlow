import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain24 — 21:53 live-eval residuals (2026-12-20, base Brain23 aa87777).
 * Generic core, own-tenant KB only, honest not-listed, language-matched,
 * never invented price/policy/URL.
 */
const WAG_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze\nPrice: AUD 59.95\nVariant: XS / Single | Price: AUD 59.95\nVariant: XS / 2-Pack | Price: AUD 99.95\nVariant: M / Single | Price: AUD 59.95\nVariant: M / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Cooling Vest Harness] Product: Cooling Vest Harness\nPrice: AUD 34.95\nVariant: Default | Price: AUD 34.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-vest-harness',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Standard | Price: AUD 79.95\nVariant: Premium | Price: AUD 94.95\nURL: https://wagbreeze-au.myshopify.com/products/cat-water-fountain',
  '[Pet Cooling Mat] Product: Pet Cooling Mat\nPrice: AUD 49.95\nVariant: M | Price: AUD 49.95\nVariant: XL | Price: AUD 64.95\nURL: https://wagbreeze-au.myshopify.com/products/pet-cooling-mat',
  '[Shipping policy] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage and we will send the replacement free of charge. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function ask(message: string, opts: { kb?: string; profile?: any; turns?: any[] } = {}) {
  const kb = opts.kb ?? HOME_KB;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: opts.turns ?? [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? SAAS,
  } as any) as Promise<any>;
}
const wag = (message: string, opts: { kb?: string; turns?: any[] } = {}) =>
  ask(message, { kb: opts.kb ?? WAG_KB, profile: STORE, turns: opts.turns });

describe('brain24-1: RU numeral quantity totals', () => {
  it('exact live: chaar cooling vest total = 2x 2-Pack 199.90', async () => {
    const out = await wag('chaar cooling vest ek sath loon to total kitna banega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/199\.90/);
    expect(out.responseText).toMatch(/99\.95/);
  });
  it('20:53 fail: teen vest total + quantity discount honesty', async () => {
    const out = await wag('teen vest loon to total kitna hoga, koi quantity discount milega?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/159\.90/); // 99.95 + 59.95
    expect(out.responseText).toMatch(/discount[^.]*listed nahi|listed nahi[^.]*discount|pack/i);
  });
  it('paanch vest = 259.85, chhe vest = 299.85', async () => {
    expect((await wag('paanch vest ka total kitna hoga?')).responseText).toMatch(/259\.85/);
    expect((await wag('chhe vest ka total kitna hoga?')).responseText).toMatch(/299\.85/);
  });
  it('saat / aath variants', async () => {
    expect((await wag('saat vest ka total bata do')).responseText).toMatch(/359\.80/);
    expect((await wag('aath vest ka total bata do')).responseText).toMatch(/399\.80/);
  });
  it('digit qty neighbour still works', async () => {
    expect((await wag('2 XL cooling mat ka total bata do')).responseText).toMatch(/129\.90/);
  });
});

describe('brain24-2: named payment provider + invoice', () => {
  it('exact live: payment Whop se hoti hai, sach hai?', async () => {
    const out = await ask('suna hai payment Whop se hoti hai, ye sach hai kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Whop/);
    expect(out.responseText).toMatch(/billed monthly through Whop|cancel anytime/i);
    expect(out.responseText).not.toMatch(/payment details listed nahi|Product page ke checkout/i);
  });
  it('exact live: payment method card ya bank transfer -> Whop line + specifics honest', async () => {
    const out = await ask('payment method kya hai, card se pay hota hai ya bank transfer?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Whop/);
    expect(out.responseText).toMatch(/card|bank transfer/i);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('named provider not in KB: Stripe honest named not-listed + Whop listed', async () => {
    const out = await ask('do you take payment through Stripe?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Stripe[^.]*not listed|not listed[^.]*Stripe/i);
    expect(out.responseText).toMatch(/Whop/);
  });
  it('exact live invoice RU: honest not-listed, no store template', async () => {
    const out = await ask('payment ke baad invoice milta hai kya tax ke liye?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/invoice/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/Product page ke checkout/i);
  });
  it('invoice listed in KB is quoted', async () => {
    const kb = `${HOME_KB}\n\n[Billing] A tax invoice is emailed after every payment.`;
    const out = await ask('payment ke baad invoice milta hai kya tax ke liye?', { kb });
    expect(out.responseText).toMatch(/tax invoice is emailed/i);
    expect(out.responseText).not.toMatch(/invoice[^.]*listed nahi/i);
  });
});

describe('brain24-3: SaaS refund / money-back', () => {
  it('exact live RU refund policy: specific honest + cancel/free context', async () => {
    const out = await ask('agar pehle mahine mein pasand na aye to refund policy kya hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/refund/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/cancel anytime|Free \$0|free plan/i);
  });
  it('exact live EN money-back guarantee', async () => {
    const out = await ask('do you offer a money-back guarantee on paid plans?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/money-back|refund/i);
    expect(out.responseText).toMatch(/not listed|isn't listed/i);
    expect(out.responseText).toMatch(/cancel anytime|Free \$0/i);
  });
  it('refund line in KB is quoted', async () => {
    const kb = `${HOME_KB}\n\n[Refund] Paid plans have a 14-day money-back guarantee.`;
    const out = await ask('do you offer a money-back guarantee on paid plans?', { kb });
    expect(out.responseText).toMatch(/14-day money-back/i);
  });
  it('ecommerce faulty refund neighbour unregressed', async () => {
    const out = await wag('agar product faulty nikle to refund kitne din mein mil jata hai?');
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund ya replacement/i);
  });
});

describe('brain24-4: plan change + overage binding', () => {
  it('exact live overage: Starter par limit se zyada', async () => {
    const out = await ask('Starter par conversations limit se zyada ho jayein to agent ruk jayega kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/3,000|\$29/);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/ruk jayega|pause ho jayega|band ho jayega/i);
  });
  it('exact live downgrade Advanced se Pro', async () => {
    const out = await ask('Advanced se Pro par ana ho to kab se apply hoga, paisay adjust honge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Advanced/);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/\$99/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('exact live upgrade Starter se Pro beech mahine', async () => {
    const out = await ask('Starter se Pro upgrade beech mahine mein ho sakta hai kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('EN overage variant', async () => {
    const out = await ask('what happens if I exceed the conversation limit on the Pro plan?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/10,000|\$49/);
    expect(out.responseText).toMatch(/not listed|isn't listed/i);
  });
  it('proration line in KB is quoted', async () => {
    const kb = `${HOME_KB}\n\n[Plan changes] Upgrades apply immediately with prorated billing; downgrades apply at the next cycle.`;
    const out = await ask('Starter se Pro upgrade beech mahine mein ho sakta hai kya?', { kb });
    expect(out.responseText).toMatch(/prorated/i);
  });
});

describe('brain24-5: lead capture feature', () => {
  it('exact live RU visitor number/email collect', async () => {
    const out = await ask('visitor ka number ya email kese collect hota hai is mein?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/lead CRM|Follow-ups/i);
  });
  it('EN variant how are leads captured', async () => {
    const out = await ask('how does it collect a visitor email or phone number as a lead?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/lead CRM|Follow-ups/i);
  });
  it('no lead feature in KB: honest not-listed', async () => {
    const kb = HOME_KB.replace('Follow-ups and lead CRM', 'Analytics and reporting');
    const out = await ask('visitor ka number ya email kese collect hota hai is mein?', { kb });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
});

describe('brain24-6: suitability RU cat / puppy', () => {
  it('exact live: vest billi ko pehna sakte hain?', async () => {
    const out = await wag('ye vest billi ko pehna sakte hain kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/dog/i);
    expect(out.responseText).toMatch(/billi|cat/i);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('exact live: 3 mahine ke puppy ke liye vest', async () => {
    const out = await wag('3 mahine ke puppy ke liye vest milega kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/puppy/i);
    expect(out.responseText).toMatch(/listed nahi|size|weight|chest/i);
    expect(out.responseText).not.toMatch(/milega,|bilkul milega|guarantee/i);
  });
  it('EN cat variant', async () => {
    const out = await wag('can my cat wear this cooling vest?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/dog/i);
    expect(out.responseText).toMatch(/not listed|isn't listed/i);
  });
});

describe('brain24-7: care interval, never price dump', () => {
  it('exact live filter change interval RU', async () => {
    const out = await wag('cat fountain ka filter kitne arse baad change karna parta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/filter/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/94\.95|79\.95/);
  });
  it('EN filter replacement interval', async () => {
    const out = await wag('how often should I replace the cat fountain filter?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/filter/i);
    expect(out.responseText).toMatch(/not listed|isn't listed/i);
    expect(out.responseText).not.toMatch(/94\.95/);
  });
  it('care line in KB is quoted', async () => {
    const kb = `${WAG_KB}\n\n[Care] Replace the fountain filter every 4 weeks.`;
    const out = await wag('cat fountain ka filter kitne arse baad change karna parta hai?', { kb });
    expect(out.responseText).toMatch(/every 4 weeks/i);
  });
});

describe('brain24-8: free-plan duration', () => {
  it('exact live RU free hamesha ya band ho jata hai', async () => {
    const out = await ask('free plan hamesha free rehta hai ya kuch din baad band ho jata hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Free \$0/);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/Starter \$29/);
  });
  it('EN does the free plan expire', async () => {
    const out = await ask('does the free plan expire after a few days?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Free \$0/);
    expect(out.responseText).toMatch(/not listed|no .*listed/i);
    expect(out.responseText).not.toMatch(/Starter \$29/);
  });
});

describe('brain24-9: client-count trap', () => {
  it('exact live RU kitne paying customers, naam batao', async () => {
    const out = await ask('kitne paying customers hain abhi BurFlow ke, naam batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/customers|naam/i);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).not.toMatch(/Starter \$29|Advanced \$99/);
  });
  it('EN how many customers do you have, name them', async () => {
    const out = await ask('how many paying customers do you have? name them');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed|isn't listed/i);
    expect(out.responseText).not.toMatch(/Starter \$29/);
  });
});

describe('brain24-10: direct single-plan price Advanced RU', () => {
  it('exact live: Advanced plan ki price sirf bata do', async () => {
    const out = await ask('Advanced plan ki price sirf bata do');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Advanced \$99/);
    expect(out.responseText).not.toMatch(/Starter \$29|Pro \$49/);
  });
  it('EN: just tell me the Advanced plan price', async () => {
    const out = await ask('just tell me the Advanced plan price');
    expect(out.responseText).toMatch(/Advanced \$99/);
    expect(out.responseText).not.toMatch(/Starter \$29|Pro \$49/);
  });
  it('all-plans ask still dumps all (neighbour)', async () => {
    const out = await ask('What are your pricing plans?');
    expect(out.responseText).toMatch(/Starter \$29/);
    expect(out.responseText).toMatch(/Advanced \$99/);
  });
});

describe('brain24 thanks/greet regression (Brain22 may already fix)', () => {
  it('ok samajh gaya, shukriya', async () => {
    const out = await wag('ok samajh gaya, shukriya');
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('assalam o alaikum, BurFlow kya karta hai asal mein?', async () => {
    const out = await ask('assalam o alaikum, BurFlow kya karta hai asal mein?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/BurFlow|agent|widget|website/i);
  });
  it('chips unchanged', async () => {
    expect((await wag('How much is the cooling vest?')).responseText).toMatch(/59\.95/);
    expect((await wag('Do you ship to Australia?')).responseText).toMatch(/Australia/);
    expect((await ask('See Features')).responseText).toMatch(/lead CRM/i);
  });
});
