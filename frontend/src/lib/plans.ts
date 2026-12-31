/**
 * Single source of truth for BurFlow plan display pricing.
 *
 * Monthly: Free $0 / Starter $29 / Pro $49 / Advanced $99.
 * Yearly is ~20% below 12 monthly payments: $278 / $470 / $950.
 * These figures must stay in step with the backend catalog
 * (engine/packages/saas-core/src/config/whop-plans.ts) and with the
 * prices configured on the Whop checkout plans themselves — the
 * checkout page is what the customer actually pays.
 */
export interface BurFlowPlan {
  id: 'free' | 'starter' | 'pro' | 'advanced';
  name: string;
  monthlyPrice: number;
  yearlyPrice: number;
  note: string;
  features: string[];
  cta: string;
  popular?: boolean;
}

export const ANNUAL_SAVINGS_PERCENT = 20;

export const BURFLOW_PLANS: BurFlowPlan[] = [
  {
    id: 'free',
    name: 'Free',
    monthlyPrice: 0,
    yearlyPrice: 0,
    note: 'Try it on one site',
    features: ['100 conversations / mo', '5 documents', '1 knowledge base', '1 team member'],
    cta: 'Get started',
  },
  {
    id: 'starter',
    name: 'Starter',
    monthlyPrice: 29,
    yearlyPrice: 278,
    note: 'For growing sites',
    features: [
      '3,000 conversations / mo',
      '50 documents',
      '5 knowledge bases',
      '5 team members',
      'Email support',
    ],
    cta: 'Request Starter',
  },
  {
    id: 'pro',
    name: 'Pro',
    monthlyPrice: 49,
    yearlyPrice: 470,
    note: 'For high-traffic teams',
    features: [
      '10,000 conversations / mo',
      '200 documents',
      '20 knowledge bases',
      '20 team members',
      'Advanced analytics',
      'Custom branding',
      'Priority support',
    ],
    cta: 'Request Pro',
    popular: true,
  },
  {
    id: 'advanced',
    name: 'Advanced',
    monthlyPrice: 99,
    yearlyPrice: 950,
    note: 'Security & scale',
    features: [
      '25,000 conversations / mo',
      '1,000 documents',
      '50 knowledge bases',
      '50 team members',
      'White-label branding',
      'Dedicated support',
      'Advanced controls',
    ],
    cta: 'Request Advanced',
  },
];
