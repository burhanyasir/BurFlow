import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';
import { PageSection } from '../../components/ui/PageSection';

const features = [
  { title: 'Knowledge-Aware Answers', description: 'Answers are grounded in your documentation, file uploads, and web content, with verification and honest declines designed to reduce unsupported or off-topic responses. Grounding lowers the risk of invented answers; it does not eliminate it.', icon: 'brain' },
  { title: 'Embed With a Snippet', description: 'Add a single snippet to your site to embed the widget. Most sites can do this in minutes, depending on how your site is built and who can edit it.', icon: 'zap' },
  { title: 'Brand-Matched Widget', description: 'Customize widget colors, logo, wording, and positioning from the dashboard so it fits your site\'s look.', icon: 'eye' },
  { title: 'Multi-Workspace Control', description: 'Manage multiple client environments or brand portfolios from one dashboard, with team roles that limit who can change configuration, knowledge, and billing.', icon: 'layers' },
  { title: 'Analytics & Operational Insights', description: 'Review conversation volume, usage, common visitor questions, and knowledge coverage in the dashboard.', icon: 'chart' },
  { title: 'Your Data, Partitioned Per Workspace', description: 'Knowledge bases, conversations, and configuration are partitioned per workspace at the application layer on shared infrastructure. We do not train public models on your customer data.', icon: 'shield' }
];

const icons: Record<string, React.ReactNode> = {
  brain: <svg className="h-8 w-8 text-[var(--color-accent-600)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a4 4 0 014 4v2a4 4 0 01-8 0V6a4 4 0 014-4z" /><path d="M20 12a8 8 0 01-16 0" /><path d="M12 22v-4" /><path d="M8 14h8" /></svg>,
  zap: <svg className="h-8 w-8 text-[var(--color-accent-600)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><polygon points="13 2 4 14 12 14 11 22 20 10 12 10 13 2" /></svg>,
  eye: <svg className="h-8 w-8 text-[var(--color-accent-600)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>,
  layers: <svg className="h-8 w-8 text-[var(--color-accent-600)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2" /><polyline points="2 17 12 22 22 17" /><polyline points="2 12 12 17 22 12" /></svg>,
  chart: <svg className="h-8 w-8 text-[var(--color-accent-600)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="20" x2="18" y2="10" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="6" y1="20" x2="6" y2="14" /></svg>,
  shield: <svg className="h-8 w-8 text-[var(--color-accent-600)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
};

export default function FeaturesPage() {
  return (
    <div>
      <PageSection
        title="AI Customer Assistance Grounded in Your Own Content."
        titleAs="h1"
        description="Scan your website, embed one snippet, and let your sales agent answer from your own content — with honest declines instead of invented answers."
        size="lg"
        className="pt-20 md:pt-28"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 md:gap-8">
          {features.map((f, i) => (
            <motion.div
              key={f.title}
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-50px' }}
              transition={{ duration: 0.5, delay: i * 0.1 }}
              className="bg-[var(--color-neutral-0)] shadow-sm border border-[var(--color-neutral-200)] rounded-xl p-6 md:p-8 hover:shadow-lg hover:-translate-y-0.5 transition-all duration-300 group"
            >
              <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-[var(--color-accent-200)] to-[var(--color-accent-200)] flex items-center justify-center mb-5 shadow-sm group-hover:shadow-md group-hover:from-[var(--color-accent-200)] group-hover:to-[var(--color-accent-200)] transition-all duration-300">
                {icons[f.icon]}
              </div>
              <h3 className="text-lg font-semibold text-[var(--color-neutral-900)] mb-3 group-hover:text-[var(--color-accent-600)] transition-colors duration-300">{f.title}</h3>
              <p className="text-sm text-[var(--color-neutral-500)] leading-relaxed">{f.description}</p>
            </motion.div>
          ))}
        </div>
        <div className="mt-12 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link to="/signup" className="inline-flex h-11 items-center rounded-full bg-[var(--color-accent-600)] px-6 text-sm font-semibold text-white">Start free</Link>
          <Link to="/pricing" className="inline-flex h-11 items-center rounded-full border border-[var(--color-neutral-200)] px-6 text-sm font-semibold text-[var(--color-neutral-900)]">See pricing</Link>
        </div>
      </PageSection>
    </div>
  );
}
