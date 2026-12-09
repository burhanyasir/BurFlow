import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

const sections = [
  {
    title: 'What Is a DPA?',
    body: 'A Data Processing Agreement (DPA) is a contract that defines how a data processor handles personal data on behalf of a data controller.',
  },
  {
    title: 'How to Request a DPA',
    body: 'Contact us through the contact page with your company name and workspace details to discuss DPA requirements. We will confirm what we can provide before you rely on it.',
  },
  {
    title: 'Data Processing Scope',
    body: 'BurFlow processes conversation data, account information, and knowledge-base content to deliver the configured service and analytics.',
  },
  {
    title: 'Security Measures',
    body: 'Measures include HTTPS transport, authenticated API access, workspace role controls, and per-workspace data partitioning. We do not claim certifications or external penetration testing that we have not obtained.',
  },
  {
    title: 'Data Subject Rights',
    body: 'Workspace owners can request help with access, correction, export, or deletion of personal data through the contact page.',
  },
  {
    title: 'Subprocessor List',
    body: 'The current subprocessor list is available at /trust/subprocessors.',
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

export default function DpaPage() {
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
          <span style={{ color: '#A1A1AA' }}>DPA</span>
        </motion.nav>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-12"
        >
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-tight">
            Data Processing Agreement
          </h1>
          <p className="mt-4 text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            How data processing terms work and how to request them.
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