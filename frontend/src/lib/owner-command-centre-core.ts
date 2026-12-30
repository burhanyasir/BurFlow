// Owner Command Centre (Burhan 2026-12-30: owner dashboard bhi
// improve, Command Centre style, existing colors). Pure
// derivations from data /owner already fetches — measured or
// null, never invented. Revenue is plan-value estimate (MRR),
// labelled as such, never "money collected".
export interface OwnerStatsInput {
  totalTenants?: number; mrr?: number; activeSubscriptions?: number;
  trialSubscriptions?: number; pastDueSubscriptions?: number;
  cancelledSubscriptions?: number; planDistribution?: Record<string, number>;
  totalConversations?: number; conversations7d?: number; conversations30d?: number;
  activeConversations?: number; totalLeads?: number; leads7d?: number; leads30d?: number;
  totalTeamMembers?: number;
  knowledge?: { documentsTotal: number; documentsFailed: number; documentsProcessing: number; tenantsWithKnowledge: number; tenantsWithoutKnowledge: number; healthy: boolean };
  topTenants?: { id: string; name: string; conversations: number }[];
  whop?: { ready: boolean; webhookSecretSet: boolean };
  system?: { status: string; dbLatencyMs: number | null };
}
export interface OwnerWaitingInput { planRequests: number; tickets: number; payments: number; known: boolean }
const num=(v:unknown):number|null=>typeof v==='number'&&Number.isFinite(v)?v:null;
const pct=(a:number|null,b:number|null)=>a===null||b===null||b<=0?null:Math.round(a/b*1000)/10;
export interface OwnerCommandView {
  businesses:number|null; active:number|null; paid:number|null; paidPct:number|null;
  mrr:number|null; mrrPerPaid:number|null; mrrPerBusiness:number|null;
  chats30d:number|null; leads30d:number|null; chatToLeadPct:number|null;
  chatsPerBusiness:number|null; leadsPerBusiness:number|null;
  waitingTotal:number|null; waiting:OwnerWaitingInput;
  funnel:{label:string;count:number|null;pctOfFirst:number|null}[];
  biggestDrop:{from:string;to:string;dropPct:number}|null;
  healthScore:number|null; healthLabel:string;
  knowledgeCoveragePct:number|null; failedFiles:number|null; noInfo:number|null;
  alerts:{level:'action'|'watch'|'good';text:string;target:string}[];
  topBusinesses:{id:string;name:string;conversations:number;sharePct:number|null}[];
  growth7d:{chats:number|null;leads:number|null};
}
export function ownerCommandView(stats:OwnerStatsInput|null,waiting:OwnerWaitingInput):OwnerCommandView{
  const businesses=num(stats?.totalTenants), active=num(stats?.activeSubscriptions);
  const dist=stats?.planDistribution;
  const paid=dist?Object.entries(dist).filter(([k])=>k!=='free').reduce((s,[,v])=>s+(num(v)??0),0):null;
  const mrr=num(stats?.mrr), chats30d=num(stats?.conversations30d), leads30d=num(stats?.leads30d);
  const funnel=[
    {label:'Businesses signed up',count:businesses},
    {label:'Active',count:active},
    {label:'On a paid plan',count:paid},
  ].map(s=>({...s,pctOfFirst:pct(s.count,businesses)}));
  let biggestDrop:OwnerCommandView['biggestDrop']=null;
  for(let i=1;i<funnel.length;i++){const p=funnel[i-1],c=funnel[i];
    if(p.count&&c.count!==null){const d=Math.round((1-c.count/p.count)*1000)/10;
      if(!biggestDrop||d>biggestDrop.dropPct)biggestDrop={from:p.label,to:c.label,dropPct:d};}}
  const failedFiles=num(stats?.knowledge?.documentsFailed), noInfo=num(stats?.knowledge?.tenantsWithoutKnowledge);
  const coverage=pct(num(stats?.knowledge?.tenantsWithKnowledge),businesses);
  // Health: measured signals only; unknown signal = no points either way.
  let score=100, signals=0;
  const deduct=(cond:boolean|null,pts:number)=>{if(cond!==null){signals++;if(cond)score-=pts;}};
  deduct(stats?.system?stats.system.status!=='ok':null,40);
  deduct(failedFiles!==null?failedFiles>0:null,15);
  deduct(noInfo!==null&&businesses?noInfo/businesses>0.25:null,15);
  deduct(num(stats?.pastDueSubscriptions)!==null?(stats!.pastDueSubscriptions??0)>0:null,15);
  deduct(stats?.whop?!stats.whop.ready:null,15);
  const healthScore=signals?Math.max(0,score):null;
  const alerts:OwnerCommandView['alerts']=[];
  if(waiting.known&&waiting.planRequests+waiting.tickets+waiting.payments>0)
    alerts.push({level:'action',text:`${waiting.planRequests+waiting.tickets+waiting.payments} item(s) waiting for you`,target:'inbox'});
  if((stats?.pastDueSubscriptions??0)>0)alerts.push({level:'action',text:`${stats!.pastDueSubscriptions} payment overdue`,target:'businesses'});
  if(failedFiles&&failedFiles>0)alerts.push({level:'watch',text:`${failedFiles} knowledge file(s) failed`,target:'businesses'});
  if(noInfo&&businesses&&noInfo/businesses>0.25)alerts.push({level:'watch',text:`${noInfo} businesses added no information yet`,target:'businesses'});
  if(stats?.system&&stats.system.status!=='ok')alerts.push({level:'action',text:'System check is not healthy',target:'health'});
  if(stats?.whop&&!stats.whop.ready)alerts.push({level:'watch',text:'Paid checkout not ready to sell yet',target:'health'});
  if(!alerts.length&&stats)alerts.push({level:'good',text:'All clear on measured signals',target:'health'});
  const top=(stats?.topTenants??[]).filter(t=>t.conversations>0).slice(0,5)
    .map(t=>({id:t.id,name:t.name,conversations:t.conversations,sharePct:pct(t.conversations,chats30d)}));
  return {businesses,active,paid,paidPct:pct(paid,businesses),mrr,
    mrrPerPaid:mrr!==null&&paid?Math.round(mrr/paid*100)/100:null,
    mrrPerBusiness:mrr!==null&&businesses?Math.round(mrr/businesses*100)/100:null,
    chats30d,leads30d,chatToLeadPct:pct(leads30d,chats30d),
    chatsPerBusiness:chats30d!==null&&businesses?Math.round(chats30d/businesses*10)/10:null,
    leadsPerBusiness:leads30d!==null&&businesses?Math.round(leads30d/businesses*10)/10:null,
    waitingTotal:waiting.known?waiting.planRequests+waiting.tickets+waiting.payments:null,waiting,
    funnel,biggestDrop,healthScore,
    healthLabel:healthScore===null?'Not measured yet':healthScore>=85?'Healthy':healthScore>=60?'Needs attention':'At risk',
    knowledgeCoveragePct:coverage,failedFiles,noInfo,alerts,topBusinesses:top,
    growth7d:{chats:num(stats?.conversations7d),leads:num(stats?.leads7d)}};
}

// Owner operations (Burhan 2026-12-30: aur features): churn risk,
// trial expiry, usage/cost per business, LLM cost/latency,
// errors/unavailable, knowledge gaps, top questions, lead/revenue,
// support SLA, audit log, alerts. Measured-or-null throughout.
export interface OwnerOpsInput {
  period?: string;
  usage?: { messages: number; tokens: number; costUsd: number } | null;
  usageByBusiness?: { id: string; name: string | null; messages: number; tokens: number; costUsd: number }[] | null;
  latency7d?: { samples: number; avgMs: number; maxMs: number } | null;
  unavailable7d?: number | null; assistantReplies7d?: number | null;
  knowledgeGaps?: number | null;
  gapsByBusiness?: { id: string; name: string | null; gaps: number }[] | null;
  topQuestions?: { question: string; asks: number }[] | null;
  leadsByBusiness?: { id: string; name: string | null; leads: number }[] | null;
  support?: { open: number; oldestOpenAt: string | null; openOver24h: number | null } | null;
  auditRecent?: { event: string; resource: string; tenantName: string | null; createdAt: string }[] | null;
}
export interface OwnerTenantRiskInput {
  id: string; name: string; plan?: string; subscriptionStatus?: string;
  trialEnd?: string | null; currentPeriodEnd?: string | null;
  conversationsCount?: number; documentsCount?: number; knowledgeBasesCount?: number;
  usageThisMonth?: number; usageLimit?: number; createdAt?: string;
}
const daysUntil=(iso:string|null|undefined,now:number)=>{if(!iso)return null;const t=Date.parse(iso);return Number.isFinite(t)?Math.ceil((t-now)/86400000):null;};
export function ownerOpsView(stats:(OwnerStatsInput&{ops?:OwnerOpsInput|null})|null,tenants:OwnerTenantRiskInput[],now=Date.now()){
  const ops=stats?.ops??null;
  const churnRisk=tenants.map(t=>{
    const reasons:string[]=[];const st=(t.subscriptionStatus||'').toLowerCase();
    const trialDays=daysUntil(t.trialEnd,now), periodDays=daysUntil(t.currentPeriodEnd,now);
    if(st==='past_due')reasons.push('payment overdue');
    if(st==='trialing'&&trialDays!==null&&trialDays<=7)reasons.push(trialDays<0?'trial ended':`trial ends in ${trialDays}d`);
    if(st==='active'&&(t.plan||'free')!=='free'&&periodDays!==null&&periodDays<=7&&periodDays>=0)reasons.push(`plan renews in ${periodDays}d`);
    if(t.usageLimit&&t.usageLimit>0&&(t.usageThisMonth??0)/t.usageLimit>=0.8)reasons.push('near chat limit');
    if((t.documentsCount??t.knowledgeBasesCount??1)===0)reasons.push('no information added');
    const ageDays=t.createdAt?Math.floor((now-Date.parse(t.createdAt))/86400000):null;
    if((t.conversationsCount??0)===0&&ageDays!==null&&ageDays>=14)reasons.push('no chats in 14+ days');
    return {id:t.id,name:t.name,reasons,trialDays};
  }).filter(t=>t.reasons.length).sort((a,b)=>b.reasons.length-a.reasons.length).slice(0,6);
  const trialExpiry=tenants.filter(t=>(t.subscriptionStatus||'').toLowerCase()==='trialing')
    .map(t=>({id:t.id,name:t.name,days:daysUntil(t.trialEnd,now)}))
    .filter(t=>t.days!==null&&t.days<=14).sort((a,b)=>(a.days??0)-(b.days??0)).slice(0,6);
  const cost=ops?.usage?.costUsd??null, mrr=num(stats?.mrr), leads30d=num(stats?.leads30d);
  const unavailable=ops?.unavailable7d??null, replies=ops?.assistantReplies7d??null;
  const oldestAgeH=ops?.support?.oldestOpenAt?Math.max(0,Math.round((now-Date.parse(ops.support.oldestOpenAt))/3600000)):null;
  const alerts:{level:'action'|'watch'|'good';text:string;target:string}[]=[];
  if(churnRisk.length)alerts.push({level:'action',text:`${churnRisk.length} business(es) at churn risk`,target:'businesses'});
  if(trialExpiry.some(t=>(t.days??99)<=3))alerts.push({level:'action',text:'A trial ends within 3 days',target:'businesses'});
  if((ops?.support?.openOver24h??0)>0)alerts.push({level:'action',text:`${ops!.support!.openOver24h} support ticket(s) open over 24 hours`,target:'inbox'});
  if(unavailable!==null&&replies&&unavailable/replies>0.02)alerts.push({level:'watch',text:`Unavailable/fallback replies ${Math.round(unavailable/replies*1000)/10}% in 7 days`,target:'health'});
  if((ops?.knowledgeGaps??0)>0)alerts.push({level:'watch',text:`${ops!.knowledgeGaps} unanswered question(s) — knowledge gaps`,target:'businesses'});
  return {ops,churnRisk,trialExpiry,alerts,
    costPerBusiness:cost!==null&&num(stats?.totalTenants)?Math.round(cost/(stats!.totalTenants as number)*10000)/10000:null,
    costPerChat:cost!==null&&ops?.usage?.messages?Math.round(cost/ops.usage.messages*10000)/10000:null,
    planValuePerLead:mrr!==null&&leads30d?Math.round(mrr/leads30d*100)/100:null,
    unavailablePct:unavailable!==null&&replies?Math.round(unavailable/replies*1000)/10:null,
    supportOldestAgeH:oldestAgeH,
    usageShare:(ops?.usageByBusiness??[]).map(u=>({...u,sharePct:pct(u.costUsd,cost)}))};
}
