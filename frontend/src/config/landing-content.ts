import {
  BookOpen,
  Gauge,
  Brain,
  RefreshCw,
  BarChart3,
  Rocket,
  ShieldCheck,
  Globe,
  Lock,
  Users,
  MessagesSquare,
  FileText,
  Sparkles,
  Check,
} from 'lucide-react';
import type { ReactNode } from 'react';

export interface LandingFeature {
  icon: typeof BookOpen;
  title: string;
  body: string;
}

export interface LandingIndustry {
  key: string;
  label: string;
  question: string;
  answer: string;
  cite: string;
  confidence: number;
}

export interface LandingPlan {
  id: 'free' | 'starter' | 'pro' | 'advanced';
  name: string;
  price: string;
  period: string;
  description: string;
  features: string[];
  cta: string;
  featured?: boolean;
}

export interface LandingFAQ {
  question: string;
  answer: string;
}

export interface LandingFooterColumn {
  title: string;
  links: { label: string; href: string }[];
}

export const BRAND = {
  name: 'BurFlow',
  tagline: 'AI Website Sales Agents That Never Guess.',
  description: 'BurFlow scans your website, learns your offers, and helps visitors discover the right product, plan, or demo next step.',
  logo: 'B',
};

export const NAV_LINKS = [
  { label: 'Product', href: '#product' },
  { label: 'Industries', href: '#industries' },
  { label: 'Pricing', href: '#pricing' },
  { label: 'FAQ', href: '#faq' },
  { label: 'Docs', href: '/docs' },
];

export const CAPABILITIES = [
  'Grounded Answers',
  'Source Citations',
  'Confidence Scoring',
  'Human Handoff',
  'Multi-language',
  'Conversation Memory',
  'Workspace Roles',
];

export const FEATURES: LandingFeature[] = [
  { icon: BookOpen, title: 'Grounded AI', body: 'Answers are grounded in your content, and citations can be shown where enabled so sources can be checked.' },
  { icon: Gauge, title: 'Confidence Guardrails', body: 'When sources do not support an answer, BurFlow is designed to clarify or decline and capture the lead for your team.' },
  { icon: Brain, title: 'Conversation Memory', body: 'Never asks customers the same question twice. Context follows the entire relationship.' },
  { icon: RefreshCw, title: 'Knowledge Sync', body: 'Update your documentation and the AI updates instantly. No retraining, no fine-tuning.' },
  { icon: BarChart3, title: 'Analytics', body: 'Understand what customers ask most, where you\'re losing trust, and where to invest.' },
  { icon: Rocket, title: 'Easy Deployment', body: 'Go live in minutes with a widget snippet, and send leads to your stack via webhook or the API.' },
];

export const INDUSTRIES: LandingIndustry[] = [
  { key: 'ecommerce', label: 'Ecommerce', question: 'Can I return this after 40 days?', answer: 'Our extended holiday policy allows returns within 60 days of purchase. I can explain the return steps from the policy; the team processes the return itself.', cite: 'Return Policy.pdf', confidence: 96 },
  { key: 'law', label: 'Law Firms', question: 'What documents do I need for my initial consultation?', answer: 'For a family law consultation, please bring photo ID, marriage certificate, and any prior filings. A partner will confirm at intake.', cite: 'Client Onboarding Guide', confidence: 94 },
  { key: 'dental', label: 'Dental Clinics', question: 'Do you accept Delta Dental PPO?', answer: 'Yes — we\'re in-network with Delta Dental PPO. Standard cleanings are fully covered twice per calendar year.', cite: 'Insurance Coverage.pdf', confidence: 99 },
  { key: 'saas', label: 'SaaS', question: 'How do I invite my team on the Business plan?', answer: 'Open Settings → Members and enter emails. Business includes 25 seats; additional seats bill monthly at $12 each.', cite: 'Team & Seats · Docs', confidence: 97 },
  { key: 'prof', label: 'Professional Services', question: 'What is your typical project timeline?', answer: 'Discovery runs 1–2 weeks, followed by a 4–6 week engagement. Every project includes a fixed-scope statement of work.', cite: 'Engagement Handbook', confidence: 95 },
];

export const PLANS: LandingPlan[] = [
  {
    id: 'free', name: 'Free', price: '$0', period: '/ month',
    description: 'Try BurFlow on one site with no commitment.',
    features: ['100 conversations / mo', '5 documents', '1 knowledge base', '1 team member'],
    cta: 'Get Started',
  },
  {
    id: 'starter', name: 'Starter', price: '$29', period: '/ month',
    description: 'For small teams launching AI-assisted support.',
    features: ['3,000 conversations / mo', '50 documents', '5 knowledge bases', '5 team members', 'Email support'],
    cta: 'Request Starter',
  },
  {
    id: 'pro', name: 'Pro', price: '$49', period: '/ month',
    description: 'For growing companies with real support volume.',
    features: ['10,000 conversations / mo', '200 documents', '20 knowledge bases', '20 team members', 'Advanced analytics', 'Priority support'],
    cta: 'Request Pro',
    featured: true,
  },
  {
    id: 'advanced', name: 'Advanced', price: '$99', period: '/ month',
    description: 'For larger sites with higher conversation volume.',
    features: ['25,000 conversations / mo', '1,000 documents', '50 knowledge bases', '50 team members', 'Advanced controls', 'Dedicated support'],
    cta: 'Request Advanced',
  },
];

export const FAQS: LandingFAQ[] = [
  { question: 'How does BurFlow actually work?', answer: 'BurFlow scans your website and learns from your pages, documents, and offers so it can answer product questions, qualify interest, and guide visitors toward the best next step.' },
  { question: 'What happens when the AI isn\'t confident?', answer: 'When the available sources do not support an answer, BurFlow is designed to clarify or decline honestly and can capture the visitor details as a lead or demo request for your own team to follow up. Grounding reduces invented answers; it cannot guarantee none ever occur.' },
  { question: 'Which knowledge sources can we connect?', answer: 'Your public website pages, documents you upload, and FAQs you add. There are no native Notion, Confluence, Google Drive, SharePoint, or Zendesk connectors — add that content as a public URL or an uploaded document.' },
  { question: 'How is workspace data handled?', answer: 'Each workspace has its own knowledge base, conversations, and team roles. See the trust center for current data-handling details, and contact us about requirements for regulated industries before relying on BurFlow for them.' },
  { question: 'How long does it take to go live?', answer: 'Start with a website scan, review what BurFlow learned, then add the widget snippet to your site.' },
  { question: 'Can we keep our existing CRM?', answer: 'Yes — keep it. BurFlow sends captured and qualified leads to an endpoint you configure via webhook (or alerts your team by email/Slack), and your CRM or automation tool takes it from there. There is no native CRM sync.' },
];

export const FOOTER_COLUMNS: LandingFooterColumn[] = [
  {
    title: 'Product',
    links: [
      { label: 'Pricing', href: '/pricing' },
      { label: 'Documentation', href: '/docs' },
      { label: 'Widget', href: '/docs/widget' },
      { label: 'API', href: '/docs/api' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'Blog', href: '/blog' },
      { label: 'Trust Center', href: '/trust' },
      { label: 'Contact', href: '/contact' },
      { label: 'Careers', href: '/contact' },
    ],
  },
  {
    title: 'Legal',
    links: [
      { label: 'Security', href: '/trust/security' },
      { label: 'Privacy', href: '/trust/privacy' },
      { label: 'Terms', href: '/terms' },
      { label: 'Cookies', href: '/cookies' },
      { label: 'DPA', href: '/trust/dpa' },
    ],
  },
  {
    title: 'Platform',
    links: [
      { label: 'Status', href: '/status' },
      { label: 'Changelog', href: '/changelog' },
      { label: 'Methodology', href: '/methodology' },
      { label: 'Integrations', href: '/docs' },
    ],
  },
];

export const HERO_BADGE_TEXT = 'Grounded AI · Now with confidence scoring';

export const PRODUCT_MOCK_DATA = {
  dashboard: { resolved: '1,284', groundedRate: '97.4%', avgConfidence: '94%', deltaResolved: '+12%', deltaGrounded: '+0.6%', deltaConfidence: '+2%' },
  health: { score: 97.4, label: 'Grounded' },
  kb: { sources: [
    { name: 'Product Docs', count: 42 },
    { name: 'Shipping Policy', count: 8 },
    { name: 'Refunds FAQ', count: 16 },
    { name: 'Legal Handbook', count: 22 },
  ]},
  insights: [
    { label: 'Shipping questions', value: 34 },
    { label: 'Refund requests', value: 22 },
    { label: 'Product specs', value: 18 },
    { label: 'Account help', value: 12 },
  ],
};
