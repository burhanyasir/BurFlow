import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

interface Subprocessor {
  name: string;
  purpose: string;
  location: string;
  dataProcessed: string;
}

const SUBPROCESSORS: Subprocessor[] = [
  {
    name: 'Vercel',
    purpose: 'Website and dashboard hosting (frontend)',
    location: 'Provider-operated regions (may include the United States)',
    dataProcessed: 'Page requests, IP addresses, browser metadata',
  },
  {
    name: 'Render',
    purpose: 'API hosting (backend services)',
    location: 'Provider-operated regions (may include the United States)',
    dataProcessed: 'Account, conversation, lead, and knowledge-base data in transit and processing',
  },
  {
    name: 'Neon',
    purpose: 'PostgreSQL database hosting',
    location: 'Provider-operated regions (may include the United States)',
    dataProcessed: 'Account, conversation, lead, and knowledge-base data at rest',
  },
  {
    name: 'Resend',
    purpose: 'Transactional email delivery (account notices, lead alerts)',
    location: 'Provider-operated regions (may include the United States)',
    dataProcessed: 'Recipient email addresses, message content, delivery metadata',
  },
  {
    name: 'Whop',
    purpose: 'Payment processing and subscription management',
    location: 'Provider-operated regions',
    dataProcessed: 'Billing information, payment records, invoice data',
  },
  {
    name: 'AI model providers (Groq, Google Gemini, xAI, OpenRouter, Anthropic)',
    purpose: 'Generating assistant replies. Providers are used in a fallback chain, so a given reply is processed by one of them.',
    location: 'Provider-operated regions (may include the United States)',
    dataProcessed: 'Visitor message, recent conversation history, and relevant knowledge-base excerpts sent to generate that reply',
  },
  {
    name: 'OpenRouter / OpenAI (embeddings)',
    purpose: 'Embedding generation for knowledge retrieval, when configured',
    location: 'Provider-operated regions (may include the United States)',
    dataProcessed: 'Knowledge-base text snippets and visitor questions sent for embedding',
  },
];

function SubprocessorRow({ sp, index }: { sp: Subprocessor; index: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: index * 0.06 }}
    >
      <div
        className="p-6 rounded-xl"
        style={{
          background: 'rgba(18,18,24,0.65)',
          backdropFilter: 'blur(28px)',
          WebkitBackdropFilter: 'blur(28px)',
          border: '1px solid rgba(255,255,255,0.08)',
        }}
      >
        <h3 className="text-lg font-bold text-white mb-2">{sp.name}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
          <div>
            <span className="text-xs font-semibold uppercase tracking-widest" style={{ color: '#6B6B76' }}>Purpose</span>
            <p className="mt-1 text-white/70">{sp.purpose}</p>
          </div>
          <div>
            <span className="text-xs font-semibold uppercase tracking-widest" style={{ color: '#6B6B76' }}>Location</span>
            <p className="mt-1 text-white/70">{sp.location}</p>
          </div>
          <div>
            <span className="text-xs font-semibold uppercase tracking-widest" style={{ color: '#6B6B76' }}>Data Processed</span>
            <p className="mt-1 text-white/70">{sp.dataProcessed}</p>
          </div>
        </div>
      </div>
    </motion.div>
  );
}

export default function SubprocessorsPage() {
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
          <span style={{ color: '#A1A1AA' }}>Subprocessors</span>
        </motion.nav>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-6"
        >
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-tight">
            Subprocessors
          </h1>
          <p className="mt-4 text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            The third-party services that actually run BurFlow today. If a provider is not listed here, we do not send your data to it.
          </p>
        </motion.div>

        <div className="space-y-4 mb-12">
          {SUBPROCESSORS.map((sp, i) => (
            <SubprocessorRow key={sp.name} sp={sp} index={i} />
          ))}
        </div>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.4 }}
        >
          <div
            className="p-6 md:p-8 rounded-xl"
            style={{
              background: 'rgba(18,18,24,0.65)',
              backdropFilter: 'blur(28px)',
              WebkitBackdropFilter: 'blur(28px)',
              border: '1px solid rgba(255,255,255,0.08)',
            }}
          >
            <h3 className="text-lg font-bold text-white mb-3">Subprocessor Vetting and Notification</h3>
            <p className="text-sm text-white/70 leading-relaxed">
              Subprocessors are used only to provide the parts of the service described on this page.
              When this list changes, we update this page. If a change matters to your organisation, contact us through the contact page before continuing to use the service.
            </p>
          </div>
        </motion.div>
      </div>
    </div>
  );
}