import { classifyBusinessType } from '../lib/business-kind-core.ts';

export interface BusinessIntelligenceSnapshot {
  businessName: string;
  industry: string;
  productsAndServices: string[];
  pricingModel: string;
  idealCustomer: string;
  trustSignals: string[];
  conversionOpportunities: string[];
  missingWebsiteContent: string[];
  intelligenceScore: number;
  conversionScore: number;
  trustScore: number;
  salesReadinessScore: number;
  /** Real setup signals present / checked — display these counts, not an invented %. */
  evidenceCount: number;
  evidenceTotal: number;
  evidenceSignals: string[];
  recommendedNextAction: string;
  welcomeMessage: string;
  suggestedQuestions: string[];
}

function normalizeIndustry(value?: string): string {
  if (!value) return 'your market';
  const cleaned = value.trim();
  if (!cleaned) return 'your market';
  return cleaned.replace(/\s+/g, ' ');
}

function inferProductsAndServices(industry: string): string[] {
  const normalized = industry.toLowerCase();
  if (normalized.includes('saas') || normalized.includes('software') || normalized.includes('tech')) {
    return ['Product guidance', 'Implementation support'];
  }
  if (normalized.includes('ecom') || normalized.includes('retail') || normalized.includes('commerce')) {
    return ['Product discovery', 'Shipping & returns guidance'];
  }
  if (normalized.includes('health') || normalized.includes('medical') || normalized.includes('care')) {
    return ['Patient support', 'Consultation guidance'];
  }
  if (normalized.includes('law') || normalized.includes('legal')) {
    return ['Case support', 'Consultation guidance'];
  }
  if (normalized.includes('rest') || normalized.includes('hotel') || normalized.includes('food')) {
    return ['Booking requests', 'Service guidance'];
  }
  return ['Core offering', 'Support guidance'];
}

function inferPricingModel(industry: string, hasFaqs: boolean): string {
  const normalized = industry.toLowerCase();
  if (normalized.includes('saas') || normalized.includes('software') || normalized.includes('tech')) {
    return hasFaqs ? 'guided plan comparison' : 'tiered pricing';
  }
  if (normalized.includes('health') || normalized.includes('medical') || normalized.includes('care')) {
    return 'custom consultation quotes';
  }
  return hasFaqs ? 'guided offer selection' : 'custom quotes';
}

function inferTrustSignals(hasFiles: boolean, hasFaqs: boolean, hasWidget: boolean, hasWebsites: boolean): string[] {
  const signals: string[] = [];
  if (hasWebsites) signals.push('website-grounded guidance');
  if (hasFiles) signals.push('document-backed answers');
  if (hasFaqs) signals.push('FAQ-ready responses');
  if (hasWidget) signals.push('live website support');
  return signals;
}

function inferMissingContent(hasFiles: boolean, hasFaqs: boolean, hasWebsites: boolean): string[] {
  const missing: string[] = [];
  if (!hasFaqs) missing.push('FAQ content');
  if (!hasFiles) missing.push('pricing or offer details');
  if (!hasWebsites) missing.push('website proof points');
  return missing.length > 0 ? missing : ['social proof and testimonials'];
}

export function deriveBusinessIntelligenceSnapshot(params: {
  businessName?: string;
  industry?: string;
  knowledge?: { files?: Array<unknown>; websites?: string[]; faqs?: string; uploaded?: boolean; };
  widgetInstalled?: boolean;
  hasConversations?: boolean;
  totalDocs?: number;
  totalSessions?: number;
}): BusinessIntelligenceSnapshot {
  const businessName = params.businessName?.trim() || 'your business';
  const industry = normalizeIndustry(params.industry);
  const knowledge = params.knowledge || {};
  const hasFiles = Boolean(knowledge.files?.length || knowledge.uploaded);
  const hasFaqs = Boolean(knowledge.faqs?.trim());
  const hasWebsites = Boolean(knowledge.websites?.length);
  const hasWidget = Boolean(params.widgetInstalled);
  const hasConversations = Boolean(params.hasConversations || params.totalSessions);

  const productsAndServices = inferProductsAndServices(industry);
  const pricingModel = inferPricingModel(industry, hasFaqs);
  const trustSignals = inferTrustSignals(hasFiles, hasFaqs, hasWidget, hasWebsites);
  // Kind from the industry the owner picked in Step 2: a store or
  // clinic must never be handed SaaS demo/plan wording, and an
  // unknown industry gets neutral next steps, not a guessed demo.
  const kind = classifyBusinessType(params.industry);
  const conversionOpportunities = kind === 'saas'
    ? [
        'Clarify pricing and plan options',
        'Surface a direct demo or contact CTA',
        'Make product comparison obvious',
      ]
    : kind === 'booking'
      ? [
          'Clarify services and pricing',
          'Surface a direct booking or contact CTA',
          'Make service comparison obvious',
        ]
      : kind === 'store'
        ? [
            'Clarify pricing and offers',
            'Surface a direct order or sign-up CTA',
            'Make product comparison obvious',
          ]
        : [
            'Clarify pricing and options',
            'Surface a direct contact CTA',
            'Make comparison obvious',
          ];
  const missingWebsiteContent = inferMissingContent(hasFiles, hasFaqs, hasWebsites);

  // Evidence-only: a score is the share of its real signals that are
  // present. No floors — an empty setup scores 0, not 40-50.
  const evidence: Array<{ label: string; present: boolean }> = [
    { label: 'documents uploaded', present: hasFiles },
    { label: 'FAQs added', present: hasFaqs },
    { label: 'website added', present: hasWebsites },
    { label: 'widget installed', present: hasWidget },
    { label: 'test conversation', present: hasConversations },
  ];
  const evidenceSignals = evidence.filter((e) => e.present).map((e) => e.label);
  const pct = (signals: boolean[]) =>
    signals.length === 0 ? 0 : Math.round((signals.filter(Boolean).length / signals.length) * 100);
  const intelligenceScore = pct(evidence.map((e) => e.present));
  const conversionScore = pct([hasWidget, hasConversations, hasFaqs]);
  const trustScore = pct([hasFiles, hasFaqs, hasWidget]);
  const salesReadinessScore = pct([hasWidget, hasFaqs, hasFiles, hasConversations]);

  const serviceLabel = productsAndServices[0]?.toLowerCase() || 'service';
  const welcomeNextStep = kind === 'saas'
    ? 'request a demo'
    : kind === 'booking'
      ? 'book an appointment'
      : kind === 'store'
        ? 'place an order'
        : 'get in touch';
  const welcomeMessage = `Welcome to \u2068${businessName}\u2069 👋 I can help you choose the right ${serviceLabel}, compare pricing, answer questions, or ${welcomeNextStep}.`;

  const suggestedQuestions = kind === 'saas'
    ? [
        `View ${productsAndServices[0] || 'Products'}`,
        'Compare Plans',
        'Pricing',
        'Services',
        'Book Demo',
        'Contact Sales',
        'FAQs',
      ]
    : kind === 'booking'
      ? [
          `View ${productsAndServices[0] || 'Services'}`,
          'Pricing',
          'Services',
          'Book Appointment',
          'Contact Us',
          'FAQs',
        ]
      : kind === 'store'
        ? [
            `View ${productsAndServices[0] || 'Products'}`,
            'Pricing',
            'Offers',
            'Shipping & Returns',
            'Contact Us',
            'FAQs',
          ]
        : [
            `View ${productsAndServices[0] || 'Offerings'}`,
            'Pricing',
            'Services',
            'Contact Us',
            'FAQs',
          ];

  return {
    businessName,
    industry,
    productsAndServices,
    pricingModel,
    idealCustomer: `Visitors evaluating ${industry.toLowerCase()} solutions`,
    trustSignals,
    conversionOpportunities,
    missingWebsiteContent,
    intelligenceScore,
    conversionScore,
    trustScore,
    salesReadinessScore,
    evidenceCount: evidenceSignals.length,
    evidenceTotal: evidence.length,
    evidenceSignals,
    recommendedNextAction: kind === 'saas'
      ? (hasWidget
          ? 'Turn this profile into a guided demo flow and keep the widget focused on pricing, services, and next-step CTAs.'
          : 'Install the widget and make the first message point visitors toward products, pricing, and demo booking.')
      : kind === 'booking'
        ? (hasWidget
            ? 'Turn this profile into a guided booking flow and keep the widget focused on services, pricing, and next-step CTAs.'
            : 'Install the widget and make the first message point visitors toward services, pricing, and booking.')
        : kind === 'store'
          ? (hasWidget
              ? 'Turn this profile into a guided shopping flow and keep the widget focused on products, pricing, and next-step CTAs.'
              : 'Install the widget and make the first message point visitors toward products, pricing, and offers.')
          : (hasWidget
              ? 'Keep the widget focused on your offerings, pricing, and next-step CTAs.'
              : 'Install the widget and make the first message point visitors toward your offerings, pricing, and contact options.'),
    welcomeMessage,
    suggestedQuestions,
  };
}
