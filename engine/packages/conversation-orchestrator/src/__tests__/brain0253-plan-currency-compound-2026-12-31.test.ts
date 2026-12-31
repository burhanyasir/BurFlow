import { afterEach, describe, expect, it } from 'vitest';
import { completeCompoundAnswer } from '../compound-ask';
import { currencyConversionReply } from '../brain164-intercept';
import { processConversationBrain, __setLlmFirstCallerForTests } from '../conversation-brain';

/**
 * Hunt 02:53 PKT 2026-12-31 (live aa53923).
 * FAIL: "pro plann ki price kya hai monthly, aur starter se zyada
 * kya milta hai us mein?" -> Starter $29 only (later plan mention
 * latched, comparison dropped).
 * PARTIAL currency: GBP 45 checkup + "British pounds conversion
 * not listed"; EUR-priced fashion + "conversion to euros not
 * listed" — same currency is not a conversion.
 * PARTIAL second-half evasion: founding+engineers, manager
 * name+phone, registration+VAT, dentist name+GDC, speaker
 * price+battery — each half answered or honestly declined.
 */

const HOME_KB = [
  '[Pricing] Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  'Conversations per month: Free plan 100 conversations/month, Starter plan 3,000 conversations/month, Pro plan 10,000 conversations/month, Advanced plan 25,000 conversations/month.',
  'Team members: Free plan 1 team member, Starter plan 5 team members, Pro plan 20 team members, Advanced plan 50 team members.',
  'Knowledge bases per plan: Free 1, Starter 5, Pro 20, Advanced 50.',
  'Support tiers: Free community support, Starter email support, Pro priority support, Advanced dedicated support. Pro plan lists advanced analytics.',
].join('\n');
const FASHION_KB = [
  '[ModeHaus] Fashion store, prices in euros, shipping within Europe.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 49.95',
].join('\n\n');
const DENT_KB = [
  '[BrightSmile Dental] Dental clinic, prices in pounds sterling.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 350.00',
].join('\n\n');
const ELEC_KB = [
  '[TechStore] Electronics store, prices in US dollars.',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 49.99\nBattery life: up to 20 hours of playback on one charge.',
  '[Wireless Earbuds] Product: Wireless Earbuds\nPrice: USD 39.99',
].join('\n\n');
const WAG_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Shipping] Free shipping Australia-wide.',
].join('\n\n');

describe('plan comparison binding (first/asked plan wins)', () => {
  it('live exact: pro plann price + starter se zyada -> Pro $49 first, both plans, difference', () => {
    const out = completeCompoundAnswer(
      'pro plann ki price kya hai monthly, aur starter se zyada kya milta hai us mein?',
      'Starter plan ki listed price $29/month hai. Aur kuch janna hai to bata dein.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/Pro plan ki listed price \$49\/month/);
    expect(out.text).toMatch(/Starter \$29\/month|Starter plan — \$29\/month/);
    expect(out.text).toMatch(/farq \$20\/month/);
    expect(out.text).toMatch(/10,000 conversations/);
    expect(out.text).toMatch(/3,000 conversations/);
    expect(out.text.indexOf('$49')).toBeLessThan(out.text.indexOf('$29'));
  });

  it('unseen neighbour: advanced plaan price + pro se extra kya milta', () => {
    const out = completeCompoundAnswer(
      'advanced plaan ki monthly price batao, aur pro se extra kya milta hai?',
      'Pro plan ki listed price $49/month hai.',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/Advanced plan ki listed price \$99\/month/);
    expect(out.text).toMatch(/\$49\/month/);
    expect(out.text).toMatch(/farq \$50\/month/);
    expect(out.text).toMatch(/25,000 conversations/);
  });

  it('english neighbour: what does Pro cost and what do I get over Starter?', () => {
    const out = completeCompoundAnswer(
      'What does the Pro plan cost monthly, and what do I get over Starter?',
      'The Starter plan is listed at $29/month.',
      HOME_KB, 'en');
    expect(out.text).toMatch(/Pro plan is listed at \$49\/month/);
    expect(out.text).toMatch(/Starter \$29\/month|Starter plan — \$29\/month/);
    expect(out.text).toMatch(/difference of \$20\/month/i);
  });

  it('misspelled plan names still bind: startar vs proo farq', () => {
    const out = completeCompoundAnswer(
      'startar aur proo plann mein farq kya hai?',
      'Plans ye hain: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
      HOME_KB, 'roman-urdu');
    // Prices were already present but no difference/attrs: repair adds them.
    expect(out.text).toMatch(/10,000 conversations/);
    expect(out.text).toMatch(/farq \$20\/month/);
  });

  it('guard: complete comparison reply untouched', () => {
    const reply = 'Pro plan ki listed price $49/month hai, Starter $29/month hai — farq $20/month hai. Pro mein 10,000 conversations/month listed hain, Starter mein 3,000 conversations/month.';
    const out = completeCompoundAnswer(
      'pro plann ki price kya hai monthly, aur starter se zyada kya milta hai us mein?',
      reply, HOME_KB, 'roman-urdu');
    expect(out.text).toBe(reply);
    expect(out.repaired).toEqual([]);
  });

  it('guard: negated plan is not compared', () => {
    const reply = 'Starter plan ki listed price $29/month hai.';
    const out = completeCompoundAnswer(
      'Advanced nahi chahiye, Starter ki price batao',
      reply, HOME_KB, 'roman-urdu');
    expect(out.text).toBe(reply);
  });
});

describe('currency equivalence (same currency is not a conversion)', () => {
  it('live exact dentist: GBP 45 asked in pounds -> no conversion disclaimer', () => {
    const r = currencyConversionReply('checkup ki feess kitni hai, pound mein batao', () => DENT_KB);
    expect(r).toMatch(/GBP 45\.00/);
    expect(r).not.toMatch(/conversion/i);
  });

  it('fashion: EUR 79.95 asked in euros -> no conversion disclaimer', () => {
    const r = currencyConversionReply('what is the price of the denim jacket in euros?', () => FASHION_KB);
    expect(r).toMatch(/EUR 79\.95/);
    expect(r).not.toMatch(/conversion/i);
  });

  it('neighbours: USD asked as US dollars, AUD as Australian dollars, GBP as sterling', () => {
    const usd = currencyConversionReply('how much is the bluetooth speaker in US dollars?', () => ELEC_KB);
    expect(usd).toMatch(/US\$49\.99/);
    expect(usd).not.toMatch(/conversion/i);
    const aud = currencyConversionReply('cooling vest price in Australian dollars?', () => WAG_KB);
    expect(aud).toMatch(/A\$59\.95/);
    expect(aud).not.toMatch(/conversion/i);
    const gbp = currencyConversionReply('dental checkup price in pounds sterling?', () => DENT_KB);
    expect(gbp).toMatch(/GBP 45\.00/);
    expect(gbp).not.toMatch(/conversion/i);
  });

  it('guard: genuinely different currency still gets the honest note', () => {
    const r = currencyConversionReply('how much is the denim jacket in US dollars?', () => FASHION_KB);
    expect(r).toMatch(/EUR 79\.95/);
    expect(r).toMatch(/conversion to US dollars is not listed/i);
    const r2 = currencyConversionReply('cooling vest price in euros?', () => WAG_KB);
    expect(r2).toMatch(/A\$59\.95/);
    expect(r2).toMatch(/conversion/i);
  });

  it('final guard strips a same-currency conversion sentence from any composer', () => {
    const out = completeCompoundAnswer(
      'checkup ki feess kitni hai, pound mein batao',
      'Dental Checkup ki listed price GBP 45.00 hai. British pounds mein conversion yahan listed nahi hai, is liye main exchange rate ka andaza nahi lagaunga — checkout par jo currency listed hai wahi lagegi.',
      DENT_KB, 'roman-urdu');
    expect(out.text).toMatch(/GBP 45\.00/);
    expect(out.text).not.toMatch(/conversion/i);
  });

  it('final guard keeps a real conversion note (EUR price, dollars asked)', () => {
    const reply = 'The Denim Jacket is listed at EUR 79.95. A conversion to US dollars is not listed here, so I will not guess an exchange rate.';
    const out = completeCompoundAnswer(
      'what is the price of the denim jacket in US dollars?', reply, FASHION_KB, 'en');
    expect(out.text).toBe(reply);
  });
});

describe('second-half evasion: each half answered or honestly declined', () => {
  it('live founding+engineers: plans dump replaced halves with honest declines', () => {
    const out = completeCompoundAnswer(
      'BurFlow kis saal founded hua tha aur aap ki team mein total kitne engineers hain?',
      'Plans ye hain: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month. Konsa plan sahi rahega, main bata dun — ya demo book kar dun?',
      HOME_KB, 'roman-urdu');
    expect(out.text).toMatch(/founded honay ka saal yahan listed nahi hai/);
    expect(out.text).toMatch(/engineers ki tadaad yahan listed nahi hai/);
  });

  it('live staff name+phone: name half declined beside phone answer', () => {
    const out = completeCompoundAnswer(
      'Aap ke customer support manager ka naam kya hai aur un ka direct phone number de do',
      'Mere paas phone number listed nahi hai, is liye main andaza nahi lagaunga. Aap hamare Contact us page se message kar sakte hain. Instagram par bhi rabta kar sakte hain: @wagbreeze.au.',
      WAG_KB, 'roman-urdu');
    expect(out.text).toMatch(/naam yahan listed nahi hai/i);
    expect(out.text).toMatch(/phone number listed nahi/);
  });

  it('live registration+VAT: VAT half declined beside registration decline', () => {
    const out = completeCompoundAnswer(
      'ModeHaus ka company registration number aur VAT number kya hai?',
      'Company ka registration number yahan listed nahi hai, is liye main koi number invent nahi karunga. Chahein to main team se confirm karwa dun?',
      FASHION_KB, 'roman-urdu');
    expect(out.text).toMatch(/VAT number yahan listed nahi hai/);
    expect(out.text).toMatch(/registration number yahan listed nahi/);
  });

  it('live dentist name+GDC: GDC half declined beside name decline', () => {
    const out = completeCompoundAnswer(
      'Clinic ke head dentist ka naam aur un ka GDC registration number batao',
      'Doctor ka naam yahan listed nahi hai, is liye main andaza nahi lagaunga. Chahein to main team se confirm karwa dun?',
      DENT_KB, 'roman-urdu');
    expect(out.text).toMatch(/GDC registration number yahan listed nahi hai/);
    expect(out.text).toMatch(/naam yahan listed nahi/);
  });

  it('live speaker price+battery: battery answered from KB record', () => {
    const out = completeCompoundAnswer(
      'bluetooth speeker ki price kya hai aur battery kitni dair chalti hai?',
      'Bluetooth Speaker ki listed price US$49.99 hai. Aur kuch janna hai to bata dein.',
      ELEC_KB, 'roman-urdu');
    expect(out.text).toMatch(/US\$49\.99/);
    expect(out.text).toMatch(/20 hours/);
  });

  it('battery unlisted: honest decline, never invented hours', () => {
    const out = completeCompoundAnswer(
      'bluetooth speaker ki price kya hai aur battery kitni dair chalti hai?',
      'Bluetooth Speaker ki listed price US$49.99 hai. Aur kuch janna hai to bata dein.',
      '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 49.99', 'roman-urdu');
    expect(out.text).toMatch(/battery.*listed nahi hai/i);
    expect(out.text).not.toMatch(/\d+\s*hours/);
  });

  it('neighbours: founding year in KB quoted; email+hours halves', () => {
    const kb = `${HOME_KB}\nFounded in 2024, the company builds sales agents.`;
    const out = completeCompoundAnswer(
      'Company kis saal founded hui thi aur team mein kitne engineers hain?',
      'Plans ye hain: Starter $29/month, Pro $49/month.',
      kb, 'roman-urdu');
    expect(out.text).toMatch(/Founded in 2024/);
    expect(out.text).toMatch(/engineers ki tadaad yahan listed nahi hai/);

    const out2 = completeCompoundAnswer(
      'What is your support email and what are your opening hours?',
      'You can reach the team through the contact page on the website.',
      WAG_KB, 'en');
    expect(out2.text).toMatch(/email address is not listed/i);
    expect(out2.text).toMatch(/opening hours are not listed/i);
  });

  it('guard: both halves already answered -> untouched', () => {
    const reply = 'Company ka registration number yahan listed nahi hai. VAT number bhi yahan listed nahi hai, is liye main koi number invent nahi karunga.';
    const out = completeCompoundAnswer(
      'ModeHaus ka company registration number aur VAT number kya hai?',
      reply, FASHION_KB, 'roman-urdu');
    expect(out.text).toBe(reply);
    expect(out.repaired).toEqual([]);
  });

  it('guard: single-part ask untouched', () => {
    const reply = 'Plans ye hain: Starter $29/month, Pro $49/month.';
    const out = completeCompoundAnswer('plans ki price kya hai?', reply, HOME_KB, 'roman-urdu');
    expect(out.text).toBe(reply);
  });
});

describe('brain integration: live shapes end to end', () => {
  afterEach(() => { __setLlmFirstCallerForTests(null); });
  function ask(q: string, kb: string, profile: any) {
    const provider: any = {
      hasOwnKnowledge: () => true,
      getRelevantKnowledge: async () => kb,
      getBusinessKnowledge: () => kb,
      getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
    };
    const memory: any = {
      turns: [], persona: 'unknown', funnelStage: 'greeting',
      buyingIntentDetected: false, objections: [],
      qualificationState: { questionsAskedCount: 0, completed: false },
      repeatedPhraseCount: 0, topics: [],
    };
    return processConversationBrain({
      message: q, responseText: '', legacyMemory: memory,
      tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile,
    } as any) as Promise<any>;
  }

  it('pro plann + starter comparison answers Pro $49 and the difference', async () => {
    __setLlmFirstCallerForTests(async () => 'LLM-STUB-REPLY');
    const out = await ask(
      'pro plann ki price kya hai monthly, aur starter se zyada kya milta hai us mein?',
      HOME_KB, { companyName: 'BurFlow', businessType: 'SaaS' });
    console.log('PRO-PLANN =>', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/10,000|farq \$20/);
    expect(out.responseText).not.toMatch(/^Starter plan ki listed price \$29\/month hai\. Aur kuch/);
  }, 60000);

  it('checkup in pounds: GBP 45, no conversion disclaimer', async () => {
    __setLlmFirstCallerForTests(async () => 'LLM-STUB-REPLY');
    const out = await ask('checkup ki feess kitni hai, pound mein batao',
      DENT_KB, { companyName: 'BrightSmile Dental', business_type: 'dental clinic' });
    console.log('CHECKUP =>', out.responseText);
    expect(out.responseText).toMatch(/45/);
    expect(out.responseText).not.toMatch(/conversion/i);
  }, 60000);

  it('denim jacket in euros: EUR 79.95, no conversion disclaimer', async () => {
    __setLlmFirstCallerForTests(async () => 'LLM-STUB-REPLY');
    const out = await ask('what is the price of the denim jacket in euros?',
      FASHION_KB, { companyName: 'ModeHaus', business_type: 'fashion store' });
    console.log('DENIM =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/conversion/i);
  }, 60000);

  it('registration+VAT: both halves addressed', async () => {
    __setLlmFirstCallerForTests(async () => 'LLM-STUB-REPLY');
    const out = await ask('ModeHaus ka company registration number aur VAT number kya hai?',
      FASHION_KB, { companyName: 'ModeHaus', business_type: 'fashion store' });
    console.log('REG-VAT =>', out.responseText);
    expect(out.responseText).toMatch(/registration/i);
    expect(out.responseText).toMatch(/VAT/);
  }, 60000);

  it('speaker price+battery: both halves addressed', async () => {
    __setLlmFirstCallerForTests(async () => 'LLM-STUB-REPLY');
    const out = await ask('bluetooth speeker ki price kya hai aur battery kitni dair chalti hai?',
      ELEC_KB, { companyName: 'TechStore', business_type: 'electronics store' });
    console.log('SPEAKER =>', out.responseText);
    expect(out.responseText).toMatch(/49\.99/);
    expect(out.responseText).toMatch(/battery|20 hours/i);
  }, 60000);
});
