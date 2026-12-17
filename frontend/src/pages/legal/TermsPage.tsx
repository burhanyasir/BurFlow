import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

const sections = [
  {
    title: '1. Introduction and Acceptance',
    body: 'These Terms of Service ("Terms") govern your use of the BurFlow platform and services ("BurFlow," "we," "us," or "our"). By accessing or using the service, you agree to be bound by these Terms. If you do not agree, do not access or use the service. These Terms apply to all visitors, users, and customers. We have not published a separate legal-entity name or postal address for BurFlow; questions about the operator of the service can be sent through the contact page, and the contracting operator will be identified before any paid checkout is enabled.',
  },
  {
    title: '2. Account Registration and Responsibilities',
    body: 'You must be at least 18 years old to create an account. You are responsible for maintaining the confidentiality of your account credentials and for all activities that occur under your account. You agree to provide accurate, current, and complete information during registration and to update it as needed. You must notify us immediately of any unauthorized use of your account.',
  },
  {
    title: '3. Subscription and Billing',
    body: 'The Free plan requires no payment. Online checkout for paid plans is not configured yet: choosing a paid plan today sends an activation request for review, no payment details are collected, and a request is not a purchase or a subscription. When paid checkout is enabled, the price and billing period will be shown before you pay, subscriptions will be billed in advance through Whop on the monthly or annual period you select, and they will renew automatically unless cancelled. Cancellation and refunds are governed by our Refund & Cancellation Policy at /refund. We may change pricing with 30 days\' notice before the change applies to a renewal. If a renewal payment fails, the subscription may be marked past due while Whop retries the charge, and paid access may end if payment cannot be collected.',
  },
  {
    title: '4. Service Description and Limitations',
    body: 'BurFlow provides grounded AI-powered support responses based on customer-uploaded knowledge sources. We strive for accuracy but the service depends on the quality and completeness of the knowledge base provided. We reserve the right to set reasonable usage limits and to suspend accounts that exceed fair use thresholds or that violate these Terms.',
  },
  {
    title: '5. Intellectual Property Rights',
    body: 'The BurFlow platform, including its software, templates, algorithms, and branding, is owned by BurFlow and protected by intellectual property laws. Customers retain all rights to their uploaded knowledge base content and conversation data. We do not claim ownership of customer data. These Terms do not grant any license to use our trademarks or branding without prior written consent.',
  },
  {
    title: '6. Data Privacy and Security',
    body: 'We process personal data as described in our Privacy Policy at /privacy. No standard Data Processing Agreement (DPA) is published or in force merely because you use BurFlow; contact us through the contact page to discuss DPA requirements and we will confirm what we can provide before you rely on it (see /trust/dpa). Current security measures include HTTPS transport, authenticated API access, workspace role controls, and per-workspace data partitioning. We do not currently hold SOC 2, HIPAA, or similar certifications, and we have not commissioned external audits or penetration tests. We do not offer selectable data-residency regions; our providers may process data in the United States and other countries, as described in the Privacy Policy and subprocessor list. Replies may be generated with third-party AI providers as disclosed in the Privacy Policy; we do not train models on customer data.',
  },
  {
    title: '7. Limitation of Liability',
    body: 'To the maximum extent permitted by law, BurFlow shall not be liable for any indirect, incidental, special, consequential, or punitive damages arising from your use of the service. Our total liability for any claim arising under these Terms shall not exceed the amount paid by you in the twelve months preceding the claim. The service is provided "as is" without warranty of uninterrupted or error-free operation.',
  },
  {
    title: '8. Termination',
    body: 'You may cancel a paid subscription as described in the Refund & Cancellation Policy at /refund, and you may delete your workspace or account through dashboard settings. We may suspend or terminate your access for violation of these Terms, with or without notice. Data retention and deletion follow the Privacy Policy: workspace data is kept while the workspace is active, deletion removes it from our primary systems, and it then cycles out of provider backups on their normal schedule; we do not promise a fixed deletion timeline. Sections 5, 6, 7, and 9 survive termination.',
  },
  {
    title: '9. Governing Law',
    body: 'These Terms do not specify a governing law or an exclusive court or forum, and nothing in them limits any mandatory rights you have under the law that applies to you. If a dispute arises, please contact us through the contact page first so we can try to resolve it. If a future paid agreement specifies a governing law or forum, it will state that before you pay.',
  },
  {
    title: '10. Contact Information',
    body: 'For questions about these Terms, contact us through the contact page.',
  },
];

function Section({ title, body, index }: { title: string; body: string; index: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, delay: index * 0.06 }}
    >
      <div
        className="p-6 md:p-8 rounded-xl"
        style={{
          background: 'rgba(18,18,24,0.65)',
          backdropFilter: 'blur(28px)',
          WebkitBackdropFilter: 'blur(28px)',
          border: '1px solid rgba(255,255,255,0.08)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.12), 0 24px 64px rgba(0,0,0,0.6)',
        }}
      >
        <h3 className="text-lg font-bold text-white mb-3">{title}</h3>
        <p className="text-sm text-white/70 leading-relaxed whitespace-pre-line">{body}</p>
      </div>
    </motion.div>
  );
}

export default function TermsPage() {
  return (
    <div className="min-h-screen" style={{ background: '#08080A' }}>
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 pt-24 pb-24">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-12"
        >
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-tight">
            Terms of Service
          </h1>
          <p className="mt-4 text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            The terms governing your use of the BurFlow platform.
          </p>
          <p className="mt-2 text-sm text-white/50">Last updated: December 17, 2026</p>
        </motion.div>

        <div className="space-y-5">
          {sections.map((s, i) => (
            <Section key={s.title} title={s.title} body={s.body} index={i} />
          ))}
        </div>
        <p className="mt-8 text-sm text-white/60">
          Related pages:{' '}
          <Link to="/privacy" className="underline underline-offset-2 hover:text-white">Privacy Policy</Link>
          {' · '}
          <Link to="/refund" className="underline underline-offset-2 hover:text-white">Refund &amp; Cancellation Policy</Link>
          {' · '}
          <Link to="/trust/dpa" className="underline underline-offset-2 hover:text-white">DPA status</Link>
          {' · '}
          <Link to="/contact" className="underline underline-offset-2 hover:text-white">Contact</Link>
        </p>
      </div>
    </div>
  );
}