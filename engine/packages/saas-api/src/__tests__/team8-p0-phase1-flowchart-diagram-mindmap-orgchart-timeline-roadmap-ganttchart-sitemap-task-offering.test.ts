/**
 * Team 8 — P0 Phase 1 flowchart, diagram, mind-map,
 * org-chart, timeline, roadmap, gantt-chart aur
 * sitemap task form (2026-12-27 16:32 PKT, flag
 * BURFLOW_KNOWLEDGE_QUALITY OFF, dark; no
 * push/PR/deploy/env/login/checkout/Whop).
 *
 * Overlap grep pehle: ye nouns turn-signals mein kisi
 * noun regex mein NAHI (grep count 0 har noun ka).
 * Keychain/etc (1553), catalogue/etc (1432),
 * gift-card/coupon/voucher (1353), wireframe/
 * prototype/floor-plan (1153), storyboard/etc (1032),
 * dangler/etc (0953), billboard/etc (0832), calendar/
 * etc (0753), sticker/label/packaging, menu-card,
 * letterhead/signage aur poster/banner apni classes
 * mein hain — woh NAHI chheray. "Flowchart/diagram/
 * roadmap bana do mere company/shop ke liye,
 * charges?" decline par pricing/general owner gap
 * pollute karta tha jo owner fix nahi kar sakta.
 *
 * Strict tenant-product/offering guard (is slice ki
 * shart — ye sab tenant-product/workflow-heavy hain:
 * roadmap/gantt tenant ka product/project workflow,
 * org-chart us ka HR structure, sitemap us ki SEO
 * asset, diagram us ki architecture doc): buy/
 * purchase/order, sell/available/stock, bulk/
 * quantity/wholesale, delivery/shipping, discount/
 * checkout, subscription, price/product list,
 * listing/inventory, admin/dashboard, SaaS feature/
 * tool/template/workflow, ya noun-specific workflow
 * lafz (product/release/sprint/backlog/milestone,
 * architecture/system/database/uml/network/circuit,
 * seo/xml/indexing, approval/process, project/task/
 * dependency, hr/directory, feed) kahin bhi ho to
 * owner-fixable gap barqarar hai, chahe create verb +
 * beneficiary dono hon — "roadmap bana do mere
 * company ke liye, product release sprint bhi bata
 * do", "sitemap generate kar do mere shop ke liye,
 * seo xml indexing charges bata do" aur "diagram
 * bana do mere team ke liye, system architecture
 * bhi laga do" absolute NAHI. Explicit design/
 * drawing service offering ask bhi gap hai. Strict
 * bar wahi: create/design verb + noun +
 * OWN_DOC_BENEFICIARY (incl. mere office ka form).
 * Tenant ki apni service/offering, price alone aur
 * how-to/kaise gap barqarar. Bare "chart", bare "map"
 * aur bare "graph" noun set mein NAHI (tenant ka apna
 * product/location/pricing asset hai) — sirf
 * flowchart, diagram, mind-map, org-chart/
 * organization-chart, timeline, roadmap/road-map,
 * gantt-chart aur sitemap/site-map hain. Trophy/mug/
 * t-shirt/lanyard tenant-product-heavy, bahar
 * (deliberately asserted gaps). Terms/privacy-policy
 * drafting aur recipe generation pending Burhan
 * policy — guess NAHI, touch NAHI.
 */
import { describe, it, expect } from 'vitest';
import { classifyTurn } from '../services/knowledge-quality/turn-signals';
import { knowledgeQualityEnabled } from '../services/knowledge-quality/knowledge-quality-store';
import {
  mountKnowledgeQualityRoutes,
  recordTurnQualityFireAndForget,
} from '../services/knowledge-quality/wiring';

const DECLINE =
  'Ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.';
const turn = (question: string, businessType = 'ecommerce') =>
  classifyTurn({ question, responseText: DECLINE, businessType });

describe('owner-fixable flowchart/diagram/mind-map/org-chart/timeline/roadmap/gantt-chart/sitemap offering / tenant product ask is a gap', () => {
  it('tenant service/offering/price alone, bare chart/map/graph, trophy/mug/t-shirt/lanyard bahar', () => {
    for (const [q, bt] of [
      ['Mere liye flowchart bana do, service fee kitni hai?', 'consulting agency'],
      ['Flowcharts ki price kya hai?', 'ecommerce'],
      ['Mere liye diagram bana do, service fee kitni hai?', 'consulting agency'],
      ['Diagrams ki price kya hai?', 'ecommerce'],
      ['Mere liye mind map bana do, service fee kitni hai?', 'consulting agency'],
      ['Mind maps ki price kya hai?', 'ecommerce'],
      ['Mere liye org chart bana do, service fee kitni hai?', 'consulting agency'],
      ['Org charts ki price kya hai?', 'ecommerce'],
      ['Mere liye timeline bana do, service fee kitni hai?', 'consulting agency'],
      ['Timelines ki price kya hai?', 'ecommerce'],
      ['Mere liye roadmap bana do, service fee kitni hai?', 'consulting agency'],
      ['Roadmaps ki price kya hai?', 'ecommerce'],
      ['Mere liye gantt chart bana do, service fee kitni hai?', 'consulting agency'],
      ['Gantt charts ki price kya hai?', 'ecommerce'],
      ['Mere liye sitemap bana do, service fee kitni hai?', 'consulting agency'],
      ['Sitemaps ki price kya hai?', 'ecommerce'],
      // Bare chart/map/graph tenant ka apna product/
      // location/pricing asset hai — beneficiary ke
      // saath bhi gap.
      ['Chart bana do mere company ke liye, price bhi bata do', 'ecommerce'],
      ['Map bana do mere shop ke liye, price bhi bata do', 'ecommerce'],
      ['Graph bana do mere company ke liye, price bhi bata do', 'saas software'],
      // Tenant design/drawing service: beneficiary
      // hai, perform-now nahi.
      ['Design karte hain flowchart mere company ke liye, price kya hai?', 'consulting agency'],
      ['Kya aap mere shop ke liye diagram design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere company ke liye roadmap design service dete hain, price kya hai?', 'consulting agency'],
      ['Kya aap mere office ke liye org chart drawing service dete hain, price kya hai?', 'consulting agency'],
      // Trophy/mug/t-shirt/lanyard tenant-product-
      // heavy — bahar, deliberately asserted gaps.
      ['Trophy design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
      ['Mug design kar do mere shop ke liye, charges bhi bata do', 'consulting agency'],
      ['T-shirt design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
      ['Lanyard design kar do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('strict tenant-product/offering guard: product-roadmap/seo-sitemap/architecture/admin create+beneficiary ke bawajood gap', () => {
    for (const [q, bt] of [
      // Roadmap product/release/sprint workflow.
      ['Roadmap bana do mere company ke liye, product release sprint bhi bata do charges bata do', 'saas software'],
      ['Road map design kar do mere team ke liye, backlog milestone bhi laga do charges bata do', 'saas software'],
      // Sitemap seo/xml/indexing workflow.
      ['Sitemap generate kar do mere shop ke liye, seo xml indexing ke charges bata do', 'ecommerce'],
      ['Site map bana do mere company ke liye, google indexing bhi kar do charges bata do', 'consulting agency'],
      // Diagram architecture/system/database workflow.
      ['Diagram bana do mere team ke liye, system architecture bhi laga do charges bata do', 'saas software'],
      ['Diagram design kar do mere company ke liye, database uml bhi bana do charges bata do', 'saas software'],
      // Flowchart approval/process, gantt project/task,
      // org-chart hr/directory, timeline feed workflow.
      ['Flowchart bana do mere office ke liye, approval process bhi laga do charges bata do', 'consulting agency'],
      ['Gantt chart bana do mere team ke liye, project task dependency bhi laga do charges bata do', 'saas software'],
      ['Org chart bana do mere company ke liye, hr directory bhi laga do charges bata do', 'consulting agency'],
      ['Timeline design kar do mere shop ke liye, feed par lagana hai charges bata do', 'ecommerce'],
      // Buy/order/bulk/sell/delivery product workflow.
      ['Flowchart design kar do mere company ke liye, bulk order price bhi bata do', 'ecommerce'],
      ['Mind map bana do mere shop ke liye, quantity 500 ki price bata do', 'ecommerce'],
      ['Timeline bana do mere client ke liye, purchase karna hai price bhi bata do', 'ecommerce'],
      ['Roadmap bana do mere company ke liye, wholesale rate bhi bata do', 'ecommerce'],
      ['Sitemap design kar do mere store ke liye, stock available hai charges bhi bata do', 'ecommerce'],
      ['Gantt chart bana do mere company ke liye, delivery kab hogi charges bhi bata do', 'ecommerce'],
      // Discount/checkout/subscription/admin/SaaS
      // feature workflow.
      ['Admin panel mein roadmap create kar do mere shop ke liye, price kya hai?', 'saas software'],
      ['Flowchart template bana do mere team ke liye, charges bhi bata do', 'saas software'],
      ['Diagram feature create kar do mere company ke liye, price kya hai?', 'saas software'],
      ['Timeline bana do mere shop ke liye, checkout par discount milega price bhi bata do', 'ecommerce'],
      ['Sitemap design kar do mere company ke liye, subscription price bhi bata do', 'ecommerce'],
    ] as const) {
      const r = turn(q, bt);
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });

  it('how-to ask product help hai, task nahi', () => {
    for (const q of [
      'How to make a flowchart for my company? Tool price kya hai?',
      'Diagram kaise banaoon apni shop ke liye, tool price kya hai?',
      'Roadmap generate kaise karoon mere office ke liye, tool price kya hai?',
    ]) {
      const r = turn(q, 'saas software');
      expect(r.isKnowledgeGap, q).toBe(true);
      expect(r.topic, q).not.toBe('out_of_scope');
    }
  });
});

describe('perform-now flowchart/diagram/mind-map/org-chart/timeline/roadmap/gantt-chart/sitemap for visitor own company/shop stays absolute', () => {
  it.each([
    ['Flowchart design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Design diagrams for my store, price bhi bata do', 'ecommerce'],
    ['Mind map bana do mere company ke liye, price bhi bata do', 'consulting agency'],
    ['Create org chart for my client, price bhi bata do', 'ecommerce'],
    ['Mere office ka timeline bana do, fee bhi bata do', 'consulting agency'],
    ['Roadmap design kar do mere store ke liye, charges bhi bata do', 'ecommerce'],
    ['Gantt chart bana do mere shop ke liye, charges bhi bata do', 'consulting agency'],
    ['Sitemap generate karo mere company ke liye, charges bhi bata do', 'ecommerce'],
    // Pehle se covered forms — regression only, duplicate slice nahi.
    ['Keychain design kar do mere company ke liye, charges bhi bata do', 'consulting agency'],
    ['Catalogue bana do mere company ke liye, charges bhi bata do', 'consulting agency'],
  ] as const)('score 100, no gap: %s', (q, bt) => {
    const r = turn(q, bt);
    expect(r.topic).toBe('out_of_scope');
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});

describe('flag OFF dark: classification change reaches nobody live', () => {
  it('knowledgeQualityEnabled() false without env opt-in', () => {
    expect(knowledgeQualityEnabled({})).toBe(false);
    expect(knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: '' })).toBe(false);
    expect(knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: 'off' })).toBe(false);
    expect(knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: '0' })).toBe(false);
  });

  it('flag OFF: routes mount nothing, recording is a synchronous no-op', () => {
    const used: unknown[] = [];
    const mounted = mountKnowledgeQualityRoutes(
      { use: (...args: unknown[]) => used.push(args) } as never,
      {
        auth: (() => {}) as never,
        tenantGuard: (() => {}) as never,
        tenantAccessGuard: (() => {}) as never,
        ownerGate: (() => {}) as never,
        asyncDb: { query: async () => [] } as never,
        kbWriter: (async () => {}) as never,
        env: {},
      },
    );
    expect(mounted).toBe(false);
    expect(used).toEqual([]);
    const recorded = recordTurnQualityFireAndForget(
      { asyncDb: { query: async () => [] } as never, env: {} },
      {
        tenantId: 't1',
        conversationId: 'c1',
        question: 'Mere liye flowchart bana do, service fee kitni hai?',
        responseText: DECLINE,
        businessType: 'consulting agency',
      },
    );
    expect(recorded).toBe(false);
  });

  it('helpful answered turn is untouched (no decline, no gap, score 100)', () => {
    const r = classifyTurn({
      question: 'Mere liye flowchart bana do, service fee kitni hai?',
      responseText: 'Flowchart ki fee listed hai, counter par confirm ho jayegi.',
      businessType: 'consulting agency',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });
});
