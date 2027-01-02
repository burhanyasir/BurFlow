// Run: node --test tests/owner-command-centre-dec30.test.ts (from frontend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ownerCommandView } from '../src/lib/owner-command-centre-core.ts';
const read=(p:string)=>readFileSync(new URL(p,import.meta.url),'utf8');
const stats={totalTenants:10,mrr:290,activeSubscriptions:8,trialSubscriptions:1,pastDueSubscriptions:1,
 planDistribution:{free:6,starter:2,pro:2},totalConversations:500,conversations7d:70,conversations30d:300,
 totalLeads:60,leads7d:14,leads30d:45,totalTeamMembers:12,
 knowledge:{documentsTotal:20,documentsFailed:2,documentsProcessing:0,tenantsWithKnowledge:7,tenantsWithoutKnowledge:3,healthy:false},
 topTenants:[{id:'a',name:'A',conversations:150}],whop:{ready:false,webhookSecretSet:false},system:{status:'ok',dbLatencyMs:12}};
test('owner KPIs measured',()=>{const v=ownerCommandView(stats,{planRequests:1,tickets:2,payments:1,known:true});
 assert.equal(v.paid,4);assert.equal(v.paidPct,40);assert.equal(v.mrrPerPaid,72.5);
 assert.equal(v.chatToLeadPct,15);assert.equal(v.waitingTotal,4);
 assert.equal(v.biggestDrop?.to,'On a paid plan');assert.ok(v.alerts.some(a=>a.text.includes('waiting')));
 assert.equal(v.topBusinesses[0].sharePct,50);});
test('empty stats nulls not invented',()=>{const v=ownerCommandView(null,{planRequests:0,tickets:0,payments:0,known:false});
 assert.equal(v.businesses,null);assert.equal(v.mrr,null);assert.equal(v.healthScore,null);
 assert.equal(v.waitingTotal,null);assert.equal(v.healthLabel,'Not measured yet');});
test('health deducts measured problems only',()=>{const v=ownerCommandView(stats,{planRequests:0,tickets:0,payments:0,known:true});
 assert.ok(v.healthScore!==null&&v.healthScore<100);assert.equal(v.knowledgeCoveragePct,70);});
test('wiring in owner panel, existing colors, no duplicate billing',()=>{
 const s=read('../src/pages/admin/owner/OwnerAdminPanel.tsx');
 assert.match(s,/Owner Command Centre/);assert.match(s,/ownerCommandView/);
 assert.equal((s.match(/Manual billing/g)||[]).length,2); // desktop sidebar + mobile nav, one route
 assert.match(s,/Not money collected/);});
import { ownerOpsView } from '../src/lib/owner-command-centre-core.ts';
test('owner ops: churn/trial/cost/errors/gaps/sla/audit measured',()=>{
 const now=Date.parse('2026-12-30T00:00:00Z');
 const v=ownerOpsView({...stats,ops:{period:'2026-12',usage:{messages:100,tokens:5000,costUsd:2},
  usageByBusiness:[{id:'a',name:'A',messages:60,tokens:3000,costUsd:1.5}],
  latency7d:{samples:50,avgMs:3000,maxMs:9000},unavailable7d:5,assistantReplies7d:100,
  knowledgeGaps:7,gapsByBusiness:[{id:'a',name:'A',gaps:7}],topQuestions:[{question:'price?',asks:9}],
  leadsByBusiness:[{id:'a',name:'A',leads:20}],support:{open:3,oldestOpenAt:'2026-12-28T00:00:00Z',openOver24h:2},
  auditRecent:[{event:'plan_changed',resource:'tenant',tenantName:'A',createdAt:'2026-12-29T00:00:00Z'}]}},
  [{id:'a',name:'A',plan:'pro',subscriptionStatus:'past_due',documentsCount:0,conversationsCount:5},
   {id:'b',name:'B',plan:'free',subscriptionStatus:'trialing',trialEnd:'2027-01-02T00:00:00Z',documentsCount:2,conversationsCount:1}],now);
 assert.equal(v.churnRisk[0].id,'a');assert.ok(v.churnRisk[0].reasons.includes('payment overdue'));
 assert.equal(v.trialExpiry[0].days,3);assert.equal(v.costPerChat,0.02);assert.equal(v.usageShare[0].sharePct,75);
 assert.equal(v.unavailablePct,5);assert.equal(v.supportOldestAgeH,48);
 assert.ok(v.alerts.some(a=>a.text.includes('churn')));assert.ok(v.alerts.some(a=>a.text.includes('24 hours')));});
test('owner ops nulls not invented + panel wiring',()=>{
 const v=ownerOpsView(null,[]);assert.equal(v.ops,null);assert.equal(v.costPerChat,null);assert.equal(v.unavailablePct,null);
 const s=read('../src/pages/admin/owner/OwnerAdminPanel.tsx');
 for(const t of ['Owner operations','Churn risk & trial expiry','Usage & LLM cost','Errors & latency','Knowledge gaps per business','Top questions & leads','Support SLA & audit log','Not measured yet'])assert.match(s,new RegExp(t.replace(/[&]/g,'&')));});
