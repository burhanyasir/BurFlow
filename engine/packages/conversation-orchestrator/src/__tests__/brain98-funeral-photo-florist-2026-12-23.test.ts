import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const LIVE=[
 '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
 '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch. Tracking is provided after dispatch.',
 '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free. Faulty or damaged items get a refund or replacement with photo proof.'].join('\n\n');
const HOME=[
 '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
 '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
const FUN=['[Funeral services] Funeral services and arrangements.',
 '[Services] Funeral director services for burial and cremation.','[Hours] Available 24 hours for funeral arrangements.'].join('\n');
const FUN_LISTED=FUN+'\n[Funeral terms] A prepaid funeral plan is available. Cremation and burial options are both available. Coffin choices are shown at the arrangement meeting. We help register the death certificate with the registry. A viewing before the service can be arranged. Transfer of the deceased is included in the service fee. A celebrant can be arranged for the service. Ashes are returned to the family in an urn.';
const PHOTO=['[Photography] Wedding photography A$300 per hour.',
 '[Services] Wedding and event photography and videography.','[Hours] Studio open Monday to Friday 9am to 5pm.'].join('\n');
const PHOTO_LISTED=PHOTO+'\n[Photo terms] A second shooter is available for weddings. Edited photos are delivered in an online gallery. RAW files are not supplied. Printing rights are included for personal use. Drone footage is available where permitted. A printed album is included in the premium package.';
const FLOR=['[Florist] Bridesmaid bouquet A$85 per bouquet.',
 '[Services] Florist for bouquets, wreaths and flower delivery.','[Hours] Open Monday to Saturday 8am to 4pm.'].join('\n');
const FLOR_LISTED=FLOR+'\n[Florist terms] Same-day flower delivery is available for orders placed before the daily cutoff. Seasonal flower substitution may apply when a flower is unavailable. A gift card message is included with every bouquet. Funeral wreaths are delivered to the service venue. Dried flower bouquets are available.';
function ask(message:string,dump:string,profile:any){
  const provider:any={hasOwnKnowledge:()=>true,getRelevantKnowledge:async()=>dump,getBusinessKnowledge:()=>dump,getAvailableTopics:()=>[],getTopicResponse:()=>null,resolveTopic:()=>null};
  const memory:any={turns:[],persona:'unknown',funnelStage:'greeting',buyingIntentDetected:false,objections:[],qualificationState:{questionsAskedCount:0,completed:false},repeatedPhraseCount:0,topics:[]};
  return processConversationBrain({message,responseText:'',legacyMemory:memory,tenantId:'t',knowledgeBaseProvider:provider,businessProfile:profile} as any) as Promise<any>;
}
const FU=(m:string)=>ask(m,FUN,{companyName:'Gentle Rest Funerals',businessType:'Funeral director'});
const PH=(m:string)=>ask(m,PHOTO,{companyName:'Lens and Light Studio',businessType:'Photography'});
const FL=(m:string)=>ask(m,FLOR,{companyName:'Bloom Street Florist',businessType:'Florist'});
const W=(m:string)=>ask(m,LIVE,{companyName:'WagBreeze Australia',businessType:'pet'});
const B=(m:string)=>ask(m,HOME,{companyName:'BurFlow',domain:'bur-flow.vercel.app',businessType:'SaaS'});
const CANNED=/temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const PRICING_DUMP=/Free \$0\/month.*Starter \$29/i;
/** Brain98 — 2026-12-23 02:32 PKT fresh class: funeral
 * services + photography/videography + florist (funeral/
 * cremation/coffin/florist/bouquet/videographer terms
 * advanced-sales mein 0 hits; brain85-97 doosri verticals
 * cover karte hain). Generic core: own-KB line quoted jab
 * listed, warna specific honest + team route; invented
 * price/deposit/turnaround/cutoff/guarantee kabhi nahi;
 * maths sahi. */
describe('brain98 funeral',()=>{
  it('prepaid funeral plan + cremation burial options compound, no invented cover',async()=>{
    const o=await FU('prepaid funeral plan lene se sab kharcha pehle se cover ho jata hai kya, aur cremation aur burial dono options milte hain kya?');
    expect(o.responseText).toMatch(/prepaid/i);
    expect(o.responseText).toMatch(/cremation/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/sab (kharcha )?cover ho (jata|jayega)/i);
  });
  it('coffin choice + viewing before service compound',async()=>{
    const o=await FU('funeral ke liye coffin hum khud choose kar sakte hain kya, aur service se pehle viewing bhi ho sakti hai kya?');
    expect(o.responseText).toMatch(/coffin/i);
    expect(o.responseText).toMatch(/viewing/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('death certificate registration + ashes urn return compound, no invented days',async()=>{
    const o=await FU('death certificate register karne mein aap madad karte hain kya, aur cremation ke baad ashes urn mein wapas milti hain kya?');
    expect(o.responseText).toMatch(/death certificate/i);
    expect(o.responseText).toMatch(/ashes|urn/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/death certificate[^.]{0,40}\d+\s*(din|days)/i);
  });
  it('transfer of deceased + celebrant compound, no invented fee',async()=>{
    const o=await FU('hospital se transfer of the deceased ka alag charge lagta hai kya, aur celebrant aap arrange kar dete hain kya?');
    expect(o.responseText).toMatch(/transfer/i);
    expect(o.responseText).toMatch(/celebrant/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/transfer[^.]{0,30}A?\$\d/i);
  });
  it('listed funeral prepaid cremation coffin certificate viewing transfer celebrant ashes quoted',async()=>{
    const o=await ask('prepaid funeral plan, cremation burial options, coffin choice, death certificate, viewing, transfer of the deceased, celebrant aur ashes urn sab bata dein?',FUN_LISTED,{companyName:'Gentle Rest Funerals',businessType:'Funeral director'});
    expect(o.responseText).toMatch(/prepaid/i);
    expect(o.responseText).toMatch(/coffin/i);
    expect(o.responseText).toMatch(/death certificate/i);
    expect(o.responseText).toMatch(/ashes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain98 photography',()=>{
  it('second shooter + RAW files compound, no invented delivery',async()=>{
    const o=await PH('wedding photography mein second shooter bhi aata hai kya, aur RAW files bhi milti hain ya sirf edited photos?');
    expect(o.responseText).toMatch(/second shooter/i);
    expect(o.responseText).toMatch(/raw/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('edited photos gallery turnaround + printing rights compound, no invented weeks',async()=>{
    const o=await PH('edited photos online gallery mein kitne hafton mein mil jati hain, aur printing rights shamil hote hain kya?');
    expect(o.responseText).toMatch(/edited|gallery/i);
    expect(o.responseText).toMatch(/printing rights/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/\d+\s*(hafton|weeks) mein mil/i);
  });
  it('drone footage + printed album compound',async()=>{
    const o=await PH('videography mein drone footage bhi shamil hota hai kya, aur printed album package mein milta hai kya?');
    expect(o.responseText).toMatch(/drone/i);
    expect(o.responseText).toMatch(/album/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('photographer sick backup guarantee honest, no invented promise',async()=>{
    const o=await PH('agar wedding wale din photographer bimar ho jaye to backup photographer ki guarantee hai kya?');
    expect(o.responseText).toMatch(/backup|photographer/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/backup photographer (zaroor|pakka) (ayega|milega)/i);
  });
  it('listed photo second shooter gallery raw printing drone album quoted',async()=>{
    const o=await ask('second shooter, edited photos gallery, RAW files, printing rights, drone footage aur printed album sab bata dein?',PHOTO_LISTED,{companyName:'Lens and Light Studio',businessType:'Photography'});
    expect(o.responseText).toMatch(/second shooter/i);
    expect(o.responseText).toMatch(/gallery/i);
    expect(o.responseText).toMatch(/printing rights/i);
    expect(o.responseText).toMatch(/album/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain98 florist',()=>{
  it('same-day flower delivery cutoff + gift card compound, no invented cutoff time',async()=>{
    const o=await FL('same-day flower delivery ke liye order kitne baje tak karna padta hai, aur bouquet ke saath gift card message shamil hota hai kya?');
    expect(o.responseText).toMatch(/same-day|delivery/i);
    expect(o.responseText).toMatch(/gift card/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/cutoff[^.]{0,20}\d+\s*(am|pm|baje)/i);
  });
  it('seasonal substitution + dried bouquet compound',async()=>{
    const o=await FL('agar bouquet wala phool season mein na mile to substitution kar dete hain kya, aur dried flower bouquet bhi milta hai kya?');
    expect(o.responseText).toMatch(/substitution|seasonal/i);
    expect(o.responseText).toMatch(/dried/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('funeral wreath venue delivery + freshness guarantee honest',async()=>{
    const o=await FL('funeral wreath service venue par deliver kar dete hain kya, aur phool fresh rehne ki guarantee hai kya?');
    expect(o.responseText).toMatch(/wreath/i);
    expect(o.responseText).toMatch(/guarantee|garanti|fresh/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed florist same-day substitution gift card wreath dried quoted',async()=>{
    const o=await ask('same-day flower delivery, seasonal substitution, gift card message, funeral wreath delivery aur dried bouquet sab bata dein?',FLOR_LISTED,{companyName:'Bloom Street Florist',businessType:'Florist'});
    expect(o.responseText).toMatch(/same-day/i);
    expect(o.responseText).toMatch(/substitution/i);
    expect(o.responseText).toMatch(/gift card/i);
    expect(o.responseText).toMatch(/wreath/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
describe('brain98 wagbreeze saas variants',()=>{
  it('vest exchange + bouquet delivery compound on wagbreeze',async()=>{
    const o=await W('cooling vest exchange karna hai size galat aa gaya, aur bouquet flower delivery bhi karte hain kya aap?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/bouquet|flower/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('funeral prepaid cremation capability on saas, no pricing dump',async()=>{
    const o=await B('funeral director ki website par prepaid funeral plan aur cremation options ke sawal BurFlow handle karega kya, cover invent kiye baghair?');
    expect(o.responseText).toMatch(/prepaid/i);
    expect(o.responseText).toMatch(/cremation/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('photographer second shooter raw capability on saas, no pricing dump',async()=>{
    const o=await B('photographer ki website par second shooter aur RAW files ke sawal widget jawab de sakta hai kya?');
    expect(o.responseText).toMatch(/second shooter/i);
    expect(o.responseText).toMatch(/raw/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('florist same-day substitution capability on saas, no pricing dump',async()=>{
    const o=await B('florist ke liye same-day flower delivery aur seasonal substitution ke sawal BurFlow handle karega kya?');
    expect(o.responseText).toMatch(/same-day|delivery/i);
    expect(o.responseText).toMatch(/substitution/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('backup photographer guarantee honest on saas',async()=>{
    const o=await B('backup photographer ki guarantee mangne wale visitor ko widget guarantee dega kya?');
    expect(o.responseText).toMatch(/backup|photographer/i);
    expect(o.responseText).toMatch(/guarantee|garanti/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('death certificate capability on saas, no invented timeline',async()=>{
    const o=await B('death certificate register karne ka sawal widget bata sakta hai kya, timeline invent kiye baghair?');
    expect(o.responseText).toMatch(/death certificate/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('multi-business florist photographer separate knowledge on saas',async()=>{
    const o=await B('florist aur photographer dono alag business ek hi BurFlow account se chal sakte hain kya, knowledge alag rahegi kya?');
    expect(o.responseText).toMatch(/alag|separate/i);
    expect(o.responseText).toMatch(/knowledge/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('drone album capability on saas, no pricing dump',async()=>{
    const o=await B('drone footage aur printed album ke sawal widget handle karega kya photography studio ke liye?');
    expect(o.responseText).toMatch(/drone/i);
    expect(o.responseText).toMatch(/album/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('funeral wreath freshness guarantee honest on saas',async()=>{
    const o=await B('funeral wreath ke phool fresh rehne ki guarantee mangne wale ko widget guarantee dega kya?');
    expect(o.responseText).toMatch(/wreath/i);
    expect(o.responseText).toMatch(/guarantee|garanti|fresh/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
});
describe('brain98 maths',()=>{
  it('visitor-premise bouquet x count total + delivery honest',async()=>{
    const o=await W('agar bridesmaid bouquet $85 per bouquet ho aur 6 bouquet chahiye hon to total kitna hoga, aur delivery us me shamil hai kya?');
    expect(o.responseText).toMatch(/510/);
    expect(o.responseText).toMatch(/delivery/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('visitor-premise photography per hour x hours total + album honest on saas',async()=>{
    const o=await B('agar wedding photography $300 per hour ho aur 8 hours book karun to total kitna hoga, aur printed album us me shamil hai kya?');
    expect(o.responseText).toMatch(/2400|2,400/);
    expect(o.responseText).toMatch(/album/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(PRICING_DUMP);
  });
  it('listed bouquet per bouquet x count total',async()=>{
    const o=await FL('6 bridesmaid bouquet chahiye hon to total kitna hoga?');
    expect(o.responseText).toMatch(/510/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed photography per hour x hours total',async()=>{
    const o=await PH('wedding photography 8 hours ke liye book karun to total kitna hoga?');
    expect(o.responseText).toMatch(/2400|2,400/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('negated delivery guard visitor bouquet maths only total',async()=>{
    const o=await W('agar bridesmaid bouquet $85 per bouquet ho aur 6 bouquet chahiye hon to total kitna hoga, delivery nahi chahiye?');
    expect(o.responseText).toMatch(/510/);
    expect(o.responseText).not.toMatch(/delivery[^.]{0,40}listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
