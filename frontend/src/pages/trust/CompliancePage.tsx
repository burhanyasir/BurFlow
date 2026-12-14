import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

const sections = [
  {
    title: 'Current Status',
    body: 'BurFlow does not currently hold SOC 2, HIPAA, or similar certifications, and we do not claim them. If a certification is a hard requirement for your organisation, contact us before relying on BurFlow so we can discuss what is and is not in place.',
  },
  {
    title: 'Data Processing',
    body: 'BurFlow processes workspace conversation and knowledge-base data to provide the service. Customers can request information about data handling, export, and deletion through the contact page.',
  },
  {
    title: 'Data Processing Transparency',
    body: 'We maintain a subprocessor list at /trust/subprocessors and describe data-handling practices in our privacy policy. Data is processed to deliver the service you configure.',
  },
  {
    title: 'Compliance Documentation',
    body: 'We do not publish audit reports or penetration-test results, because we have not commissioned them. Questions about security documentation can be sent through the contact page and we will answer with what actually exists.',
  },
  {
    title: 'Regional Data Residency',
    body: 'We do not currently offer selectable data-residency regions. Contact us if data location is a requirement for your deployment.',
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

export default function CompliancePage() {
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
          <span style={{ color: '#A1A1AA' }}>Compliance</span>
        </motion.nav>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-12"
        >
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-tight">
            Compliance
          </h1>
          <p className="mt-4 text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            An honest summary of our current compliance status and data-handling practices.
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