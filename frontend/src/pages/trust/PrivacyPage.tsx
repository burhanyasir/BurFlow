import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

const sections = [
  {
    title: 'What Data We Collect',
    body: 'Account data (name, email address, company name, website URL) provided at registration; conversation data (visitor messages, assistant replies, and metadata) exchanged through a customer\'s widget, kept within that customer\'s workspace; lead details a visitor shares in conversation (such as name, email, phone, or company), which are saved to the workspace owner\'s lead inbox; website content we crawl from a customer\'s own site to build their knowledge base; and usage metrics about feature use and response volumes. Payment details are collected by Whop, our payment provider — we do not store card numbers.',
  },
  {
    title: 'How Replies Are Generated (AI Processing)',
    body: 'Replies are generated with the help of third-party large language model providers (listed on our subprocessors page). To produce a reply, the visitor\'s message, recent conversation history, and relevant excerpts from the customer\'s knowledge base are sent to whichever provider answers that request. Some replies are produced by deterministic rules or quoted directly from the knowledge base without a model call. We do not train models on customer data, and we do not sell personal data.',
  },
  {
    title: 'How Data Is Used',
    body: 'Conversation and lead data are used to deliver replies, show the workspace owner their conversations, leads, and analytics, and operate the service. Website content is used only to answer questions for that customer\'s workspace. Account data is used to run the account, send service email (such as lead alerts and account notices via Resend), and process subscriptions through Whop.',
  },
  {
    title: 'Visitor Behaviour Signals',
    body: 'On a customer\'s site, the widget records coarse, aggregate behaviour signals only after the visitor has given explicit consent — nothing is collected before consent. The signals help the owner see where visitors need help: page type, the page path (without query strings), dwell and scroll buckets, an allowlisted traffic-source category (such as "google" or "direct" — never the full referring URL), and a one-way hash of an ephemeral per-tab session key. We do not collect names, form values, keystrokes, mouse trails, device fingerprints, or IP addresses for this, owners only ever see aggregates, and collection also stops entirely when the visitor\'s browser sends Do Not Track or Global Privacy Control, when the site sets the widget\'s behaviour opt-out, or when the visitor has opted out. These signals are stored with the workspace\'s analytics and deleted with the workspace.',
  },
  {
    title: 'Where Data Is Processed',
    body: 'Our website is hosted on Vercel, our API on Render, and our database on Neon (PostgreSQL). Email is sent through Resend and payments through Whop. AI providers process conversation text as described above. These providers may process data in the United States and other countries, so data may be transferred outside your country. We do not offer selectable data-residency regions, so contact us before relying on BurFlow if data location is a requirement. The full list is on our subprocessors page.',
  },
  {
    title: 'Data Retention and Deletion',
    body: 'Workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active; we do not automatically purge it on a fixed schedule, so owners who want data gone should delete it. Workspace owners can delete individual leads and conversations, delete their whole workspace, or delete their entire account (including every workspace they own) from dashboard settings — deletion removes the data from our primary systems, including the knowledge-base index, and it then cycles out of provider backups on their normal schedule. Specific-data deletion can also be requested through the contact page. Billing records held by Whop are subject to Whop\'s retention. We do not promise fixed deletion timelines we cannot verify with every provider — contact us and we will confirm what was deleted.',
  },
  {
    title: 'Cookies and Browser Storage',
    body: 'BurFlow does not set authentication or analytics cookies. The dashboard keeps your sign-in token and theme preference in your browser\'s local storage, and the widget keeps a visitor session identifier in local storage on the customer\'s site so a conversation can continue across page loads. Whop may set its own cookies on its checkout pages. See our cookie policy for details.',
  },
  {
    title: 'Certifications',
    body: 'BurFlow does not currently hold SOC 2, HIPAA, or similar certifications, and we do not claim them. If a certification is a hard requirement for your organisation, contact us before relying on BurFlow so we can discuss what is and is not in place.',
  },
  {
    title: 'Your Choices',
    body: 'Workspace owners can export their leads and conversations, correct account details, and delete leads, conversations, their workspace, or their whole account as described above. Visitors who shared contact details with a business through its widget should contact that business, or us through the contact page, to have those details removed — the business can delete the lead and conversation from its workspace.',
  },
  {
    title: 'Contact for Privacy Questions',
    body: 'For privacy-related inquiries, data subject requests, or questions about this policy, contact us through the contact page. Last updated: December 17, 2026.',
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
        <p className="text-sm text-white/70 leading-relaxed">{body}</p>
      </div>
    </motion.div>
  );
}

export default function PrivacyPage() {
  return (
    <div className="min-h-screen" style={{ background: '#08080A' }}>
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 pt-24 pb-24">
        <motion.nav
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex items-center gap-2 text-sm mb-10"
          style={{ color: '#6B6B76' }}
        >
          <Link to="/trust" className="hover:text-white transition-colors">
            Trust Center
          </Link>
          <span>&rarr;</span>
          <span style={{ color: '#A1A1AA' }}>Privacy</span>
        </motion.nav>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-12"
        >
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-tight">
            Privacy Policy
          </h1>
          <p className="mt-4 text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            How we handle, protect, and respect your data — and your customers' data.
          </p>
        </motion.div>

        <div className="space-y-5">
          {sections.map((s, i) => (
            <Section key={s.title} title={s.title} body={s.body} index={i} />
          ))}
        </div>
      </div>
    </div>
  );
}