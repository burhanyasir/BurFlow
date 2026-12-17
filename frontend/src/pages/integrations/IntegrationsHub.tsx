import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { SEO } from '../../components/SEO';

// Honesty rule: BurFlow has no native HubSpot/Salesforce/Zapier/Intercom/
// Calendly integration. What exists is generic lead webhooks (lead.captured /
// lead.qualified), Slack lead alerts via a webhook URL, email alerts, the
// REST API, and in-chat booking *requests* the team confirms. Every card
// below says which of those it actually is.
const integrations = [
  {
    slug: 'hubspot',
    name: 'HubSpot (via webhook)',
    description: 'No native HubSpot sync. Send lead events by webhook to an endpoint or automation you configure, and let that create/update HubSpot contacts.',
    category: 'CRM · via webhook',
    icon: '🟠',
  },
  {
    slug: 'salesforce',
    name: 'Salesforce (via webhook)',
    description: 'No native Salesforce sync. Send lead events by webhook to your own endpoint or automation, and let that create Salesforce leads.',
    category: 'CRM · via webhook',
    icon: '☁️',
  },
  {
    slug: 'slack',
    name: 'Slack lead alerts',
    description: 'Get a Slack message via your incoming-webhook URL when a lead is captured or qualifies.',
    category: 'Notifications',
    icon: '💬',
  },
  {
    slug: 'zapier',
    name: 'Zapier (via webhook)',
    description: 'No BurFlow app in Zapier. Point a BurFlow lead webhook at a Zapier catch hook and build your Zap from there.',
    category: 'Automation · via webhook',
    icon: '⚡',
  },
  {
    slug: 'intercom',
    name: 'Intercom (via webhook)',
    description: 'No Intercom handoff or conversation transfer. A lead webhook can notify your own system; conversations stay in BurFlow.',
    category: 'Support · via webhook',
    icon: '🔵',
  },
  {
    slug: 'calendly',
    name: 'Calendly & booking requests',
    description: 'No Calendly embed or calendar sync. BurFlow takes booking requests in chat for your team to confirm, and can share a booking link from your knowledge base.',
    category: 'Scheduling · requests',
    icon: '📅',
  },
];

export default function IntegrationsHub() {
  return (
    <>
      <SEO
        title="Integrations | BurFlow Webhooks, Slack Alerts & API"
        description="BurFlow sends captured and qualified leads via generic webhooks (point them at Zapier or your own CRM endpoint), Slack lead alerts, email, and a REST API. No native HubSpot, Salesforce, Intercom, or Calendly integration."
        canonicalPath="/integrations"
      />
      <div className="mx-auto max-w-4xl px-6 pt-24 pb-20">
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
          <h1 className="text-4xl font-bold tracking-tight text-[var(--color-neutral-900)] md:text-5xl">
            Integrations
          </h1>
          <p className="mt-4 text-lg text-[var(--color-neutral-500)]">
            What BurFlow actually connects today: generic lead webhooks, Slack lead alerts, email alerts, and a REST API. There are no native HubSpot, Salesforce, Zapier, Intercom, or Calendly integrations — the pages below explain the honest webhook route for each.
          </p>

          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {integrations.map((integration, i) => (
              <motion.div
                key={integration.slug}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.08, duration: 0.4 }}
              >
                <Link
                  to={`/integrations/${integration.slug}`}
                  className="block rounded-2xl border border-[var(--color-neutral-200)] bg-white p-6 shadow-sm transition hover:border-[var(--color-accent-600)] hover:shadow-md"
                >
                  <span className="text-3xl">{integration.icon}</span>
                  <span className="ml-3 inline-block rounded-full bg-[var(--color-neutral-100)] px-2.5 py-0.5 text-xs font-medium text-[var(--color-neutral-600)]">
                    {integration.category}
                  </span>
                  <h2 className="mt-3 text-lg font-semibold text-[var(--color-neutral-900)]">
                    {integration.name}
                  </h2>
                  <p className="mt-2 text-sm text-[var(--color-neutral-500)]">
                    {integration.description}
                  </p>
                  <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-[var(--color-accent-600)]">
                    Learn more →
                  </span>
                </Link>
              </motion.div>
            ))}
          </div>

          <div className="mt-14 rounded-2xl border border-[var(--color-neutral-200)] bg-gradient-to-br from-[var(--color-accent-600)]/5 to-white p-8 text-center">
            <h2 className="text-2xl font-bold text-[var(--color-neutral-900)]">
              Don't see your tool?
            </h2>
            <p className="mt-3 text-[var(--color-neutral-500)]">
              BurFlow has a REST API and signed lead webhooks (lead.captured, lead.qualified). Point a webhook at your own endpoint, a Zapier catch hook, or your CRM automation.
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link
                to="/docs/api"
                className="inline-flex h-11 items-center justify-center rounded-full bg-[var(--color-accent-600)] px-6 text-sm font-semibold text-white transition-all hover:-translate-y-0.5 hover:shadow-lg"
              >
                View API docs
              </Link>
              <Link
                to="/"
                className="inline-flex h-11 items-center justify-center rounded-full border border-[var(--color-neutral-200)] bg-white px-6 text-sm font-semibold text-[var(--color-neutral-900)] transition-all hover:-translate-y-0.5 hover:shadow-md"
              >
                Try BurFlow free
              </Link>
            </div>
          </div>
        </motion.div>
      </div>
    </>
  );
}
