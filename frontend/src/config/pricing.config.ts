export interface PricingTier {
  id: string;
  name: string;
  badge?: string;
  priceMonthly: number | string;
  priceAnnually?: number | string;
  unit: string;
  description: string;
  features: string[];
  ctaText: string;
  ctaHref: string;
  isPopular?: boolean;
}

export const PRICING_TIERS: PricingTier[] = [
  {
    id: 'free',
    name: 'Free',
    priceMonthly: 0,
    priceAnnually: 0,
    unit: '/ month',
    description: 'Try BurFlow on one site with no commitment.',
    features: [
      '100 conversations / mo',
      '5 documents',
      '1 knowledge base',
      '1 team member',
      'Community support',
    ],
    ctaText: 'Get Started',
    ctaHref: '/signup',
    isPopular: false,
  },
  {
    id: 'starter',
    name: 'Starter',
    priceMonthly: 29,
    priceAnnually: 24,
    unit: '/ month',
    description: 'For small teams launching AI-assisted support.',
    features: [
      '3,000 conversations / mo',
      '50 documents',
      '5 knowledge bases',
      '5 team members',
      'Email support',
    ],
    ctaText: 'Request Starter',
    ctaHref: '/signup?plan=starter',
    isPopular: false,
  },
  {
    id: 'pro',
    name: 'Pro',
    badge: 'Most Popular',
    priceMonthly: 49,
    priceAnnually: 39,
    unit: '/ month',
    description: 'For growing companies with real support volume.',
    features: [
      '10,000 conversations / mo',
      '200 documents',
      '20 knowledge bases',
      '20 team members',
      'Advanced analytics',
      'Priority support',
    ],
    ctaText: 'Request Pro',
    ctaHref: '/signup?plan=pro',
    isPopular: true,
  },
  {
    id: 'advanced',
    name: 'Advanced',
    badge: 'Enterprise',
    priceMonthly: 99,
    priceAnnually: 79,
    unit: '/ month',
    description: 'For larger sites with higher conversation volume.',
    features: [
      '25,000 conversations / mo',
      '1,000 documents',
      '50 knowledge bases',
      '50 team members',
      'White-label branding',
      'Advanced controls',
      'Dedicated support',
    ],
    ctaText: 'Contact Sales',
    ctaHref: '/contact?inquiry=enterprise',
    isPopular: false,
  },
];

export const PRICING_FAQS = [
  {
    question: 'How does the Free plan work?',
    answer: 'Create an account on the Free plan — no credit card required — connect your knowledge base and test live answers within the Free plan limits. Upgrade to a paid plan when you need more volume or features.',
  },
  {
    question: 'What happens when confidence is low?',
    answer: 'When retrieval and verification do not support an answer, BurFlow is designed to ask a clarifying question or decline honestly, and can capture the visitor details for your own team to follow up.',
  },
  {
    question: 'Can I change or upgrade my plan later?',
    answer: 'Paid plans currently start with an activation request while online checkout is not configured. Cancellation terms are in the Refund & Cancellation Policy at /refund; Whop-billed memberships are cancelled in Whop.',
  },
  {
    question: 'Does BurFlow work with our existing helpdesk?',
    answer: 'BurFlow learns from your website and documents you add, and sends captured/qualified leads to your team by email, Slack webhook, or a generic webhook to an endpoint you configure (for example a Zapier catch hook or your own CRM endpoint). There are no native Zendesk, Help Scout, or Shopify integrations, and no Shopify app.',
  },
];
