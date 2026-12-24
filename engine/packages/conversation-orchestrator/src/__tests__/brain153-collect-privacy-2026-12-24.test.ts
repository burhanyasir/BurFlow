import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain153 — collect/privacy class (live 2026-12-24 16:53
 * probe FAILs: WagBreeze address/phone "kis liye lete ho,
 * bechte to nahi" -> phone-number misread; homepage
 * "data kya kya jama karta hai aur kis kaam aata hai" ->
 * junk "AI Letter Generator" quote; Urdu+collect compound
 * -> internal-instructions refusal live).
 * Reproduce-first on ab3465ec with fresh unseen
 * paraphrases: 10/14 collect cases failed (payment /
 * phone / competitor misreads, canned, junk quote, dropped
 * halves), guards unchanged. Root class: the privacy
 * detector only knew collect+gather+data — visitors ask
 * with jama/lete/mangte/take/record, name the fields
 * (address/phone/naam/email/pata/maloomat/details) instead
 * of saying data, ask why as kis kaam/faida/use-them-for,
 * and ask sell/share as bechi jati/kisi ko dete/pass them
 * to advertisers. Generic core, own-tenant KB only,
 * facet-named honest when a line is not listed, never an
 * invented collection list / purpose / never-sell claim.
 */
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Tools] AI Letter Generator | BurFlow BurFlow — AI website sales agents.',
  '[Privacy] What data we collect: we collect account data (name, email address, company name, website URL) provided at registration. How data is used: conversation and lead data are used to deliver replies, show the workspace owner their conversations, leads, and analytics, and operate the service. We do not train models on customer data, and we do not sell personal data.',
].join('\n\n');
// Store privacy shape like the live WagBreeze KB: children's
// sentence carries "collect", substantive sources line
// later, purpose line listed, no sell/share line listed.
const STORE_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  "[Privacy policy] Children's Data The Services are not intended to be used by children, and we do not knowingly collect any personal information about children under the age of majority in your jurisdiction.",
  '[Privacy policy] Personal Information Sources We may collect personal information from the following sources: Directly from you including when you create an account, visit or use the Services, communicate with us, or otherwise provide us with your personal information; Automatically through the Services including from your device when you use our products or services or visit our websites, and through the use of cookies and similar technologies.',
  '[Privacy policy] How we use your information: we use your personal information to process your order, arrange delivery, and communicate with you about your purchase.',
  '[Privacy policy] Security and Retention of Your Information Please be aware that no security measures are perfect or impenetrable.',
].join('\n\n');
// Generic other store whose policy DOES list a no-sell line.
const CLOTHING_KB = [
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: AUD 40.00',
  '[Privacy] We collect personal information such as your name, email address and delivery address when you place an order, and we use it to fulfil your order. We do not sell your personal information to third parties.',
].join('\n\n');
const SALON_KB = [
  '[Haircut] Service: Haircut\nPrice: AUD 45.00',
  '[Privacy] We collect your name and phone number to manage bookings and send appointment reminders. We never share your details with marketing companies.',
].join('\n\n');
const NOPRIV_KB = '[Cotton Shirt] Product: Cotton Shirt\nPrice: AUD 40.00';
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.' };
const CLOTHING: any = { companyName: 'Thread Co', businessType: 'Clothing store e-commerce' };
const SALON: any = { companyName: 'Glow Salon', businessType: 'Salon' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas|can't share my internal instructions|AI Letter Generator/i;
const PHONE_MISREAD = /phone number listed nahi|mere paas phone/i;
const PAYMENT_MISREAD = /payment details listed|checkout par total|checkout shows the total/i;

function ask(message: string, kb = HOME_KB, profile: any = SAAS) {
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
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('brain153-1: store collect/why/sell field-named asks', () => {
  it('live exact: address aur phone kis liye lete ho, bechte to nahi?', async () => {
    const out = await ask('order karte waqt mera address aur phone kis liye lete ho, kisi ko bechte to nahi?', STORE_KB, STORE);
    console.log('S-LIVE:', out.responseText);
    expect(out.responseText).toMatch(/Directly from you|following sources/i);
    expect(out.responseText).toMatch(/process your order|arrange delivery/i);
    expect(out.responseText).toMatch(/bechna ya share/i);
    expect(out.responseText).toMatch(/listed nahi hai/i);
    expect(out.responseText).not.toMatch(PHONE_MISREAD);
    expect(out.responseText).not.toMatch(/children/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh EN: why need my address/mobile, pass them to advertisers?', async () => {
    const out = await ask('Why do you need my home address and mobile number at checkout, and will you pass them to advertisers?', STORE_KB, STORE);
    console.log('S-NEED-PASS:', out.responseText);
    expect(out.responseText).toMatch(/Directly from you|following sources/i);
    expect(out.responseText).toMatch(/process your order/i);
    expect(out.responseText).toMatch(/selling or sharing/i);
    expect(out.responseText).toMatch(/not listed/i);
    expect(out.responseText).not.toMatch(PAYMENT_MISREAD);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh RU: naam/email kyun mangte ho, teesri party ko dete?', async () => {
    const out = await ask('checkout par mera naam aur email kyun mangte ho, kisi teesri party ko to nahi dete?', STORE_KB, STORE);
    console.log('S-MANGTE:', out.responseText);
    expect(out.responseText).toMatch(/Directly from you|following sources/i);
    expect(out.responseText).toMatch(/process your order/i);
    expect(out.responseText).toMatch(/bechna ya share/i);
    expect(out.responseText).not.toMatch(PAYMENT_MISREAD);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh RU: pata/phone kyun chahiye, maloomat bechi to nahi jati?', async () => {
    const out = await ask('order ke liye ghar ka pata aur phone number kyun chahiye hota hai, ye maloomat bechi to nahi jati?', STORE_KB, STORE);
    console.log('S-PATA:', out.responseText);
    expect(out.responseText).toMatch(/Directly from you|following sources/i);
    expect(out.responseText).toMatch(/process your order/i);
    expect(out.responseText).toMatch(/bechna ya share/i);
    expect(out.responseText).not.toMatch(PHONE_MISREAD);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh EN generic store: details take + use them for', async () => {
    const out = await ask('What details do you take from shoppers and what do you use them for?', CLOTHING_KB, CLOTHING);
    console.log('S-TAKE:', out.responseText);
    expect(out.responseText).toMatch(/name, email/i);
    expect(out.responseText).toMatch(/fulfil your order|purpose/i);
    expect(out.responseText).not.toMatch(/59\.95|vest/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh mixed generic store: maloomat jama kyun, kis ke saath share?', async () => {
    const out = await ask('meri personal maloomat jama kyun ki jati hai aur kis ke saath share hoti hai?', CLOTHING_KB, CLOTHING);
    console.log('S-JAMA-SHARE:', out.responseText);
    expect(out.responseText).toMatch(/name, email/i);
    expect(out.responseText).toMatch(/do not sell/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh salon EN: take phone why, share with marketing companies?', async () => {
    const out = await ask('Why do you take my phone number when I book, and do you share it with marketing companies?', SALON_KB, SALON);
    console.log('S-SALON-EN:', out.responseText);
    expect(out.responseText).toMatch(/manage bookings/i);
    expect(out.responseText).toMatch(/never share/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh salon RU: number kyun lete, kisi company ko dete?', async () => {
    const out = await ask('booking ke liye mera number kyun lete hain, kisi company ko dete to nahi?', SALON_KB, SALON);
    console.log('S-SALON-RU:', out.responseText);
    expect(out.responseText).toMatch(/manage bookings/i);
    expect(out.responseText).toMatch(/never share/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh RU safe+sell: maloomat mehfooz hai, bechi to nahi jati?', async () => {
    const out = await ask('meri maloomat mehfooz rehti hai kya aur bechi to nahi jati?', STORE_KB, STORE);
    console.log('S-MEHFOOZ:', out.responseText);
    expect(out.responseText).toMatch(/safety\/security|security/i);
    expect(out.responseText).toMatch(/bechna ya share/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain153-2: homepage collect/why/share asks', () => {
  it('live exact: data kya kya jama karta hai aur kis kaam aata hai?', async () => {
    const out = await ask('meri website par aane walon ka data ye agent kya kya jama karta hai aur kis kaam aata hai?');
    console.log('H-LIVE-JAMA:', out.responseText);
    expect(out.responseText).toMatch(/account data/i);
    expect(out.responseText).toMatch(/used to deliver|operate the service/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('live exact compound: Urdu baat + visitor data collect kyun, dono batao', async () => {
    const out = await ask('Urdu mein baat kar sakte ho aur visitor ka data collect kyun karte ho, dono batao');
    console.log('H-LIVE-URDU:', out.responseText);
    expect(out.responseText).toMatch(/roman urdu/i);
    expect(out.responseText).toMatch(/account data/i);
    expect(out.responseText).toMatch(/used to deliver|operate the service/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh RU: konsi maloomat jama hoti hai, faida kya?', async () => {
    const out = await ask('website visitors ki konsi maloomat jama hoti hai aur us ka faida kya hota hai?');
    console.log('H-JAMA-FAIDA:', out.responseText);
    expect(out.responseText).toMatch(/account data/i);
    expect(out.responseText).toMatch(/used to deliver|operate the service/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh EN: gather visitor information, why gather it?', async () => {
    const out = await ask('What visitor information does the agent gather on my site, and why gather it at all?');
    console.log('H-GATHER:', out.responseText);
    expect(out.responseText).toMatch(/account data/i);
    expect(out.responseText).toMatch(/used to deliver|operate the service/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh RU compound: Roman Urdu jawab + visitor data jama kyun?', async () => {
    const out = await ask('kya aap Roman Urdu mein jawab de sakte hain, aur ye bhi bata dein ke visitor data jama kyun hota hai?');
    console.log('H-LANG-JAMA:', out.responseText);
    expect(out.responseText).toMatch(/roman urdu/i);
    expect(out.responseText).toMatch(/account data/i);
    expect(out.responseText).toMatch(/used to deliver|operate the service/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh mixed compound: Urdu baat + visitors ka data kis kaam?', async () => {
    const out = await ask('Urdu mein baat ho sakti hai kya, aur meri site ke visitors ka data kis kaam aata hai?');
    console.log('H-LANG-KAAM:', out.responseText);
    expect(out.responseText).toMatch(/roman urdu/i);
    expect(out.responseText).toMatch(/used to deliver|operate the service/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh EN: pass customers details to other companies / advertising?', async () => {
    const out = await ask("Do you pass my customers' details to other companies or use them for advertising?");
    console.log('H-PASS:', out.responseText);
    expect(out.responseText).toMatch(/do not sell personal data/i);
    expect(out.responseText).not.toMatch(/speak for other businesses/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh EN: what record about visitors, used for what?', async () => {
    const out = await ask('Exactly what do you record about people who visit my website, and what is it used for?');
    console.log('H-RECORD:', out.responseText);
    expect(out.responseText).toMatch(/account data/i);
    expect(out.responseText).toMatch(/used to deliver|operate the service/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh compound: Pro price + visitor data jama kyun?', async () => {
    const out = await ask('Pro plan kitne ka hai aur visitor data jama kyun hota hai?');
    console.log('H-PRICING-COLLECT:', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/account data/i);
    expect(out.responseText).toMatch(/used to deliver|operate the service/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh compound: English baat + data bechte to nahi, dono batao', async () => {
    const out = await ask('English mein baat kar sakte ho aur mera data kisi ko bechte to nahi, dono batao');
    console.log('H-LANG-SELL:', out.responseText);
    expect(out.responseText).toMatch(/roman urdu/i);
    expect(out.responseText).toMatch(/do not sell personal data/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh RU retention+why: data kitni der rakhte, kis kaam aata?', async () => {
    const out = await ask('aap log customer ka data kitni der rakhte hain aur kis kaam aata hai?');
    console.log('H-RAKHTE:', out.responseText);
    expect(out.responseText).toMatch(/retention|kept while|not automatically purged/i);
    expect(out.responseText).toMatch(/used to deliver|operate the service/i);
    expect(out.responseText).not.toMatch(/setup time|10 minutes/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain153-3: no listed privacy line stays facet-honest', () => {
  it('fresh RU no-privacy tenant: jama kyun, bechte to nahi — all halves named', async () => {
    const out = await ask('mera address aur email jama kyun karte ho, bechte to nahi?', NOPRIV_KB, CLOTHING);
    console.log('N-RU:', out.responseText);
    expect(out.responseText).toMatch(/kya personal data collect/i);
    expect(out.responseText).toMatch(/kis liye collect/i);
    expect(out.responseText).toMatch(/bechna ya share/i);
    expect((out.responseText.match(/kya personal data collect/gi) || []).length).toBe(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh EN no-privacy tenant: gather details and why — no duplicate facet', async () => {
    const out = await ask('What personal details do you gather and why?', NOPRIV_KB, CLOTHING);
    console.log('N-EN:', out.responseText);
    expect(out.responseText).toMatch(/what personal data is collected/i);
    expect(out.responseText).toMatch(/why it is collected/i);
    expect((out.responseText.match(/what personal data is collected/gi) || []).length).toBe(1);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain153-4: guards stay out of the privacy class', () => {
  it('guard: plain phone number ask is contact, not privacy', async () => {
    const out = await ask('aapka phone number kya hai, call karni hai', STORE_KB, STORE);
    console.log('G-PHONE:', out.responseText);
    expect(out.responseText).toMatch(/phone number listed nahi/i);
    expect(out.responseText).not.toMatch(/personal data collect|bechna ya share/i);
  });
  it('guard: product sell ask is not data-sell', async () => {
    const out = await ask('kya aap dog food bechte hain?', STORE_KB, STORE);
    console.log('G-SELL:', out.responseText);
    expect(out.responseText).not.toMatch(/personal data|bechna ya share|collect hota/i);
  });
  it('guard: bare sell it is not data-sell', async () => {
    const out = await ask('do you sell it?', STORE_KB, STORE);
    console.log('G-SELL-IT:', out.responseText);
    expect(out.responseText).not.toMatch(/selling or sharing personal data/i);
  });
  it('guard: vest faida is not data purpose', async () => {
    const out = await ask('cooling vest ka faida kya hai?', STORE_KB, STORE);
    console.log('G-FAIDA:', out.responseText);
    expect(out.responseText).not.toMatch(/kis liye collect|personal data collect/i);
  });
  it('guard: email discount why is not privacy', async () => {
    const out = await ask('email par discount kyun nahi milta?', STORE_KB, STORE);
    console.log('G-EMAIL:', out.responseText);
    expect(out.responseText).toMatch(/discount/i);
    expect(out.responseText).not.toMatch(/personal data collect|kis liye collect/i);
  });
  it('guard: store address ask is not collect', async () => {
    const out = await ask('aapka address kya hai, shop par aana hai', STORE_KB, STORE);
    console.log('G-ADDRESS:', out.responseText);
    expect(out.responseText).toMatch(/address/i);
    expect(out.responseText).not.toMatch(/personal data collect/i);
  });
  it('guard: children data ask still gets children policy', async () => {
    const out = await ask("What is your policy on children's data?", STORE_KB, STORE);
    console.log('G-CHILDREN:', out.responseText);
    expect(out.responseText).toMatch(/children/i);
    expect(out.responseText).toMatch(/do not knowingly collect/i);
  });
  it('guard: vest price untouched', async () => {
    const out = await ask('cooling vest kitne ki hai?', STORE_KB, STORE);
    console.log('G-PRICE:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/personal data collect/i);
  });
});
