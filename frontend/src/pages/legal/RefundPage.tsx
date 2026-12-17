import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

const sections = [
  {
    title: 'Current Status: Paid Checkout Is Not Configured Yet',
    body: 'Online checkout for paid BurFlow plans is not configured yet. Choosing a paid plan today sends an activation request for owner review: no payment details are collected, no charge is made, and a request is not a purchase or a subscription, so there is nothing to refund. The Free plan requires no payment. The sections below describe how cancellation and refunds work once paid checkout through Whop is enabled and a subscription has actually been paid for.',
  },
  {
    title: 'How Paid Subscriptions Will Be Billed',
    body: 'Paid subscriptions are billed in advance through Whop on the monthly or annual period shown at checkout before you pay, and they renew automatically at the end of each period unless cancelled. Card details are collected and held by Whop, not by BurFlow. We may change pricing with 30 days\' notice before the change applies to a renewal.',
  },
  {
    title: 'Cancelling a Whop Subscription',
    body: 'If your membership is billed through Whop, cancel it in Whop (the billing dashboard links you there; only the workspace owner can manage billing). If you cancel effective at the end of the current period, paid access continues until that period ends and the workspace then moves to the Free plan. If Whop reports the membership as cancelled with immediate effect, paid access ends when that cancellation takes effect and the workspace moves to the Free plan. Cancelling stops future renewals; it does not by itself refund the current period.',
  },
  {
    title: 'Cancelling a Non-Whop Subscription',
    body: 'If a paid subscription is not billed through Whop, the workspace owner can cancel it from the billing dashboard. That cancellation takes effect immediately: the workspace moves to the Free plan straight away rather than at the end of the period, so export anything you need first.',
  },
  {
    title: 'Refunds',
    body: 'Fees for a period that has already started are not refunded pro rata for partial use, unused time, downgrading, or changing your mind, including the unused remainder of an annual period. Exceptions are duplicate or erroneous charges, a charge taken after a cancellation had already taken effect, and any refund required by applicable law or by Whop as the payment provider. To ask about a charge, contact us through the contact page with your workspace and Whop receipt details. Any approved or required refund is returned through Whop to the original payment method; how long it then takes to appear depends on Whop and your bank, so we do not promise a fixed number of days. What a refund does to paid access: a full refund of the current period\'s payment — including partial refunds that add up to the full amount — revokes paid access and moves the workspace to the Free plan, as does a lost payment dispute (chargeback). A partial refund on its own does not end paid access. If a dispute is later decided in our favour and the paid period has not ended, paid access is restored.',
  },
  {
    title: 'Failed Renewal Payments',
    body: 'If a renewal charge fails, the subscription is marked past due while Whop retries the payment. Paid access is kept for a grace period of up to 7 days after the end of the paid period — not indefinitely. If payment still cannot be collected by the end of that 7-day grace period, paid access ends (including the widget) and the workspace moves to the Free plan, even if Whop is still retrying. Updating your payment method in Whop during the grace period is the fastest way to avoid losing paid access.',
  },
  {
    title: 'Questions',
    body: 'For questions about a charge, cancellation, or this policy, contact us through the contact page. Last updated: December 17, 2026.',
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

export default function RefundPage() {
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
            Refund &amp; Cancellation Policy
          </h1>
          <p className="mt-4 text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            How cancelling works, when paid access ends, and when a refund is available.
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
          <Link to="/terms" className="underline underline-offset-2 hover:text-white">Terms of Service</Link>
          {' · '}
          <Link to="/pricing" className="underline underline-offset-2 hover:text-white">Pricing</Link>
          {' · '}
          <Link to="/contact" className="underline underline-offset-2 hover:text-white">Contact</Link>
        </p>
      </div>
    </div>
  );
}
