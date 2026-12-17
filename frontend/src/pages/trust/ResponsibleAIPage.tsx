import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

const sections = [
  {
    title: 'How Replies Are Actually Generated',
    body: 'Most BurFlow replies are generated with the help of third-party large language model providers (listed on our subprocessors page), using the visitor message, recent conversation history, and relevant excerpts retrieved from the customer knowledge base. Some replies are produced by deterministic rules or quoted directly from the knowledge base without a model call. Grounding, verification, and honest declines reduce the risk of invented answers; they do not eliminate it, and a generated reply can still be wrong.',
  },
  {
    title: 'Grounding in Verified Knowledge',
    body: 'BurFlow retrieves from the customer\'s own sources — website content it crawled, uploaded documents, FAQs, and structured data — using keyword search, blended with vector (semantic) search when an embedding provider is configured, and passes the relevant excerpts to the model as context. Answers are designed to stay within that material, and a verifier checks generated claims against the retrieved sources where that check applies. If the sources are incomplete, outdated, or wrong, answers can be too; keeping the knowledge base accurate is essential.',
  },
  {
    title: 'Confidence Scoring and Guardrails',
    body: 'Retrieval strength and verification results are used to decide whether BurFlow should answer, ask a clarifying question, or decline honestly instead of inventing an answer. These checks lower the chance of an unsupported reply but cannot guarantee that every answer is correct, so workspace owners should review conversations and correct their source content when they spot errors.',
  },
  {
    title: 'Human Oversight and Escalation',
    body: 'When BurFlow cannot answer from the available sources, it can ask a clarifying question, decline, or capture the visitor\'s details as a lead or demo request for the workspace owner\'s own team to follow up. BurFlow does not operate a staffed human-operator queue that takes over visitor conversations.',
  },
  {
    title: 'No Training on Customer Data',
    body: 'We do not train models on customer data. To generate a reply, the visitor message, recent history, and knowledge-base excerpts are sent to whichever listed AI provider answers that request, as disclosed in our Privacy Policy. Each workspace has its own knowledge base and configuration, partitioned from other workspaces at the application layer.',
  },
  {
    title: 'Transparency in AI Responses',
    body: 'Where citations are enabled, the widget can display the source used for an answer so visitors and workspace owners can check it. Citation display is optional, and not every reply — for example a clarifying question or an honest decline — has a source passage to cite.',
  },
  {
    title: 'Bias and Other Limits',
    body: 'Language models and source content can both carry bias, and grounding does not remove that risk. We do not claim expert template review or bias testing that we have not done. Workspace owners should review how BurFlow answers sensitive topics for their business and fix the underlying source content where needed.',
  },
  {
    title: 'Reviewing Quality',
    body: 'Workspace owners can review conversations, leads, and analytics in their dashboard and improve their knowledge base based on what visitors actually ask. We evaluate answer quality against test questions and fix grounding or decline failures we find, but no evaluation can prove that every future answer will be correct.',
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

export default function ResponsibleAIPage() {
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
          <span style={{ color: '#A1A1AA' }}>Responsible AI</span>
        </motion.nav>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-12"
        >
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-tight">
            Responsible AI
          </h1>
          <p className="mt-4 text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            How BurFlow replies are generated, what grounding does and does not guarantee, and where the limits are.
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