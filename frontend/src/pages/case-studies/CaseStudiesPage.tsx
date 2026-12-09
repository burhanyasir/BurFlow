import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { SEO } from '../../components/SEO';
import { Helmet } from 'react-helmet-async';

// Illustrative scenarios only — these are example use cases, not customer
// results. Replace with verified customer stories (with permission) when available.
const caseStudies = [
  {
    slug: 'saas-demo-booking-scenario',
    company: 'Example: B2B SaaS site',
    industry: 'SaaS',
    metric: '01',
    metricLabel: 'illustrative scenario',
    title: 'Guiding pricing-page visitors toward a demo',
    excerpt: 'A visitor comparing plans can ask questions in context and be guided to book a demo instead of leaving a static form unfilled.',
    results: [
      { label: 'Visitor path', before: 'Static form', after: 'Guided conversation' },
      { label: 'Answers', before: 'Search the site', after: 'Grounded in site content' },
      { label: 'Next step', before: 'Unclear', after: 'Demo or lead capture' },
    ],
    quote: 'Example scenario — not a customer quote or measured result.',
    author: 'Illustrative',
    role: 'Example use case',
  },
  {
    slug: 'agency-qualification-scenario',
    company: 'Example: services agency',
    industry: 'Agency',
    metric: '02',
    metricLabel: 'illustrative scenario',
    title: 'Qualifying enquiries before they reach the team',
    excerpt: 'Common questions about services and fit can be handled in the conversation, with qualified enquiries handed to the team with context.',
    results: [
      { label: 'First response', before: 'Wait for email', after: 'In-conversation' },
      { label: 'Qualification', before: 'Manual', after: 'Intent signals captured' },
      { label: 'Handoff', before: 'No context', after: 'Transcript included' },
    ],
    quote: 'Example scenario — not a customer quote or measured result.',
    author: 'Illustrative',
    role: 'Example use case',
  },
  {
    slug: 'ecommerce-product-scenario',
    company: 'Example: online store',
    industry: 'Ecommerce',
    metric: '03',
    metricLabel: 'illustrative scenario',
    title: 'Answering product questions on product pages',
    excerpt: 'Shoppers can ask about sizing, delivery, or returns and get answers grounded in the store content, with a clear next step.',
    results: [
      { label: 'Product questions', before: 'Leave to search', after: 'Answered in context' },
      { label: 'Recommendations', before: 'Generic', after: 'Based on catalogue content' },
      { label: 'Next step', before: 'Unclear', after: 'Guided to purchase' },
    ],
    quote: 'Example scenario — not a customer quote or measured result.',
    author: 'Illustrative',
    role: 'Example use case',
  },
];

export default function CaseStudiesPage() {
  return (
    <>
      <SEO
        title="Use Cases | How BurFlow Guides Website Visitors"
        description="Illustrative scenarios showing how BurFlow guides website visitors toward demos, leads, and purchases."
        canonicalPath="/case-studies"
      />
      <Helmet>
        <script type="application/ld+json">{JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: 'BurFlow Use Cases',
          description: 'Illustrative BurFlow use-case scenarios.',
          mainEntity: {
            '@type': 'ItemList',
            itemListElement: caseStudies.map((cs, i) => ({
              '@type': 'ListItem',
              position: i + 1,
              item: {
                '@type': 'Article',
                headline: cs.title,
                description: cs.excerpt,
                author: { '@type': 'Person', name: cs.author },
              },
            })),
          },
        })}</script>
      </Helmet>
      <div className="mx-auto max-w-4xl px-6 pt-24 pb-20">
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
          <h1 className="text-4xl font-bold tracking-tight text-[var(--color-neutral-900)] md:text-5xl">
            Use Cases
          </h1>
          <p className="mt-4 text-lg text-[var(--color-neutral-500)]">
            Illustrative scenarios — examples of how BurFlow can guide visitors, not measured customer results.
          </p>

          <div className="mt-12 space-y-8">
            {caseStudies.map((cs, i) => (
              <motion.article
                key={cs.slug}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.1, duration: 0.4 }}
                className="rounded-2xl border border-[var(--color-neutral-200)] bg-white p-8"
              >
                <div className="flex items-start gap-6">
                  <div className="shrink-0 rounded-2xl bg-[var(--color-accent-600)]/10 p-6 text-center">
                    <p className="text-3xl font-bold text-[var(--color-accent-600)]">{cs.metric}</p>
                    <p className="mt-1 text-xs text-[var(--color-neutral-500)]">{cs.metricLabel}</p>
                  </div>
                  <div>
                    <span className="inline-block rounded-full bg-[var(--color-neutral-100)] px-3 py-0.5 text-xs font-medium text-[var(--color-neutral-600)]">
                      {cs.industry}
                    </span>
                    <h2 className="mt-2 text-2xl font-bold text-[var(--color-neutral-900)]">{cs.title}</h2>
                    <p className="mt-2 text-[var(--color-neutral-500)]">{cs.excerpt}</p>
                  </div>
                </div>

                {/* Results grid */}
                <div className="mt-6 grid grid-cols-3 gap-4">
                  {cs.results.map(r => (
                    <div key={r.label} className="rounded-xl bg-[var(--color-neutral-50)] p-4 text-center">
                      <p className="text-xs font-medium text-[var(--color-neutral-400)]">{r.label}</p>
                      <p className="mt-1 text-sm text-[var(--color-neutral-400)] line-through">{r.before}</p>
                      <p className="text-lg font-bold text-[var(--color-accent-600)]">{r.after}</p>
                    </div>
                  ))}
                </div>

                {/* Quote */}
                <blockquote className="mt-6 rounded-xl border-l-4 border-[var(--color-accent-600)]/30 bg-[var(--color-accent-600)]/5 p-6">
                  <p className="text-[var(--color-neutral-700)] italic">"{cs.quote}"</p>
                  <figcaption className="mt-3 text-sm">
                    <span className="font-semibold text-[var(--color-neutral-900)]">{cs.author}</span>
                    <span className="text-[var(--color-neutral-400)]"> · {cs.role}, {cs.company}</span>
                  </figcaption>
                </blockquote>
              </motion.article>
            ))}
          </div>

          {/* CTA */}
          <div className="mt-14 rounded-2xl bg-[var(--color-accent-600)] p-8 text-center">
            <h2 className="text-2xl font-bold text-white">Try it on your own site</h2>
            <p className="mt-2 text-white/80">Start free and run a scan of your website.</p>
            <Link
              to="/signup"
              className="mt-6 inline-flex h-11 items-center justify-center rounded-full bg-white px-6 text-sm font-semibold text-[var(--color-accent-600)] transition-all hover:-translate-y-0.5 hover:shadow-lg"
            >
              Get started free
            </Link>
          </div>
        </motion.div>
      </div>
    </>
  );
}
