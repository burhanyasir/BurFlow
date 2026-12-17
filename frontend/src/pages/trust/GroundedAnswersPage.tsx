import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

const sections = [
  {
    title: 'What Are Grounded Answers?',
    body: 'A grounded answer is generated from excerpts retrieved from the customer\'s own content — crawled website pages, uploaded documents, FAQs, product documentation, or structured data — rather than from the model\'s general knowledge alone. Keyword retrieval — blended with vector (semantic) retrieval when an embedding provider is configured — finds the relevant passages, a language model drafts the reply from them, and verification checks claims against the retrieved sources where that check applies. This reduces invented answers; it does not make error impossible.',
  },
  {
    title: 'How Citations Work',
    body: 'Where citations are enabled, the widget can display the source document or passage used for an answer. Citation display is optional, and replies such as clarifying questions or honest declines may have no source passage to cite.',
  },
  {
    title: 'Confidence Scoring',
    body: 'BurFlow uses retrieval strength and verification results to judge whether the available sources support an answer. Weak or missing support is treated as low confidence rather than filled in from the model\'s general knowledge.',
  },
  {
    title: 'What Happens When Confidence Is Low',
    body: 'When support is weak, BurFlow is designed to ask a clarifying question or decline honestly instead of inventing an answer, and it can capture the visitor\'s details as a lead or demo request for the workspace owner\'s team. These safeguards reduce risk but cannot guarantee that no unsupported answer ever reaches a visitor.',
  },
  {
    title: 'Follow-Up by Your Team',
    body: 'Leads and demo requests BurFlow captures go to the workspace owner\'s inbox and analytics, where their own team can follow up with the conversation context. BurFlow does not run a staffed operator queue that takes over visitor chats.',
  },
  {
    title: 'Benefits Over Traditional Chatbots',
    body: 'Ungrounded chatbots can produce plausible-sounding but incorrect answers. Grounding replies in your own content, verifying claims against retrieved passages, and declining when support is missing makes invented pricing, policies, and product details much less likely — but the risk is reduced, not zero, and answer quality still depends on the accuracy of your source content.',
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

export default function GroundedAnswersPage() {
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
          <span style={{ color: '#A1A1AA' }}>Grounded Answers</span>
        </motion.nav>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-12"
        >
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-tight">
            Grounded Answers
          </h1>
          <p className="mt-4 text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            How retrieval, verification, and honest declines keep answers tied to your content — and what they cannot guarantee.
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