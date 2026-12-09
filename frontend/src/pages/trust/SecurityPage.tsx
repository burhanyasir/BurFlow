import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

const sections = [
  {
    title: 'Certifications',
    body: 'BurFlow does not currently hold SOC 2 or similar certifications, and we do not claim them. Security questions can be sent through the contact page.',
  },
  {
    title: 'Transport Security',
    body: 'Traffic between browsers, the widget, and our APIs is served over HTTPS. Access to workspace data requires authenticated requests.',
  },
  {
    title: 'Access Controls',
    body: 'Workspaces support team roles so owners can limit who can change configuration, knowledge, and billing settings.',
  },
  {
    title: 'Tenant Isolation',
    body: 'Knowledge bases, conversation data, and configuration are partitioned per workspace at the application layer, so one customer workspace cannot read another workspace\'s data through the product.',
  },
  {
    title: 'Security Reviews',
    body: 'We have not commissioned external penetration tests and do not claim otherwise. We fix reported vulnerabilities as they are identified; please report suspected issues through the contact page.',
  },
  {
    title: 'Incident Response',
    body: 'If we confirm an incident affecting customer data, we will notify affected workspace owners with what we know and what we are doing about it.',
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

export default function SecurityPage() {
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
          <span style={{ color: '#A1A1AA' }}>Security</span>
        </motion.nav>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-12"
        >
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-tight">
            Security
          </h1>
          <p className="mt-4 text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            We design and operate our platform with security as a foundational requirement, not an afterthought.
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