import { ObjectionCategory, ObjectionResult } from './types';

export function handleObjection(message: string): ObjectionResult {
  const text = message.toLowerCase();

  // 1. Price Objection
  if (/expensive|why pay|too high|cost too much|why $99|cheaper alternative/i.test(text)) {
    return {
      isObjection: true,
      category: 'price',
      groundedAnswer:
        "Pricing depends on the plan that fits your volume — the current plans and prices are listed on the pricing page, and you can start free and upgrade when you need more. Tell me your visitor volume and I will point you to the right tier.",
      sources: ['Pricing Overview', 'Value Proposition'],
      proof: 'Pricing vs value summary with estimated ROI calculations',
      documentation: '/docs/pricing-comparison',
      caseStudy: '/case-studies/customer-xyz-pricing-savings',
      faq: '/faq#pricing',
      comparison: '/compare',
      recommendedCTA: 'start_free_trial',
    };
  }

  // 2. Hallucination / Grounding Objection
  if (/hallucinate|make up|wrong answers|false info|guessing|hallucination/i.test(text)) {
    return {
      isObjection: true,
      category: 'security',
      groundedAnswer:
        "Answers are retrieved from your own indexed content with keyword (BM25) search — blended with vector similarity when embeddings are available for the workspace — and verification checks generated claims against those sources where that check applies. When support is weak, it is designed to clarify or decline honestly instead of guessing; that reduces invented answers, it does not make them impossible.",
      sources: ['How It Works', 'Grounding Architecture'],
      proof: 'Grounding pipeline and verification summary',
      documentation: '/docs/grounding-and-verification',
      caseStudy: '/case-studies/security-compliance',
      faq: '/faq#data-privacy',
      comparison: '/docs/grounding-vs-generic',
      recommendedCTA: 'book_demo',
    };
  }

  // 3. Security & Data Privacy Objection
  if (/security|privacy|train on data|used to train|public models|data leak|safe/i.test(text)) {
    return {
      isObjection: true,
      category: 'security',
      groundedAnswer:
        "Your workspace data is kept separate from other workspaces, and we do not train models on your customer conversations. To be upfront: we do not currently hold SOC 2 or similar certifications, SSO/SAML is not available today, and conversation text is processed by the AI providers listed on our subprocessors page. If a certification is a hard requirement, tell us before relying on BurFlow.",
      sources: ['Trust & Security', 'Enterprise Features'],
      proof: 'Security controls and compliance certifications summary',
      documentation: '/docs/security',
      caseStudy: '/case-studies/security-implementation',
      faq: '/faq#security',
      comparison: '/docs/security-comparison',
      recommendedCTA: 'talk_enterprise_sales',
    };
  }

  // 4. Setup Complexity Objection
  if (/hard to setup|difficult|need developer|complex engineering|coding skills/i.test(text)) {
    return {
      isObjection: true,
      category: 'setup',
      groundedAnswer:
        "Deployment takes under 10 minutes with zero complex engineering! Simply upload your existing PDF, Markdown, or HTML docs into your dashboard, copy one HTML `<script>` tag into your site's `<head>`, and your widget is live.",
      sources: ['Integration Guide — Quick Start'],
      proof: 'Quick start integration checklist',
      documentation: '/docs/integration-quick-start',
      caseStudy: '/case-studies/fast-deploy',
      faq: '/faq#integration',
      comparison: '/docs/integration-compare',
      recommendedCTA: 'developer_docs',
    };
  }

  // 5. Competition Objection (ChatGPT / Intercom / Zendesk)
  if (/chatgpt|intercom|zendesk|ada|gorgias|custom wrapper|build in house/i.test(text)) {
    return {
      isObjection: true,
      category: 'competition',
      groundedAnswer:
        "Unlike a raw ChatGPT wrapper answering from general knowledge, we retrieve from your own content and checks claims against those sources where verification applies, declining honestly when support is weak. Pricing is flat monthly plans listed on the pricing page, not per-resolution fees.",
      sources: ['Competitive Positioning', 'Pricing Overview'],
      proof: 'Comparison summary and differentiation highlights',
      documentation: '/docs/compare',
      caseStudy: '/case-studies/switch-from-competitor',
      faq: '/faq#compare',
      comparison: '/compare',
      recommendedCTA: 'book_demo',
    };
  }

  // 6. Enterprise Procurement Objection
  if (/procurement|net-30|purchase order|msa|security questionnaire|custom contract/i.test(text)) {
    return {
      isObjection: true,
      category: 'enterprise_procurement',
      groundedAnswer:
        "Enterprise annual agreements support Purchase Orders, Net-30 invoicing terms, custom MSAs, dedicated Technical Account Managers (TAM), and 99.9% uptime SLA guarantees. We can also provide our Security Questionnaire Dossier upon request.",
      sources: ['Enterprise Features — Procurement']
    };
  }

  return {
    isObjection: false,
    category: 'none',
    groundedAnswer: '',
    sources: [],
    proof: undefined,
    documentation: undefined,
    caseStudy: undefined,
    faq: undefined,
    comparison: undefined,
    recommendedCTA: 'none',
  };
}
