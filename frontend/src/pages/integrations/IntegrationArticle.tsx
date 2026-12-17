import { useParams, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { SEO } from '../../components/SEO';

interface IntegrationData {
  name: string;
  icon: string;
  description: string;
  benefits: string[];
  setupSteps: string[];
  useCases: Array<{ title: string; description: string }>;
  faqs: Array<{ q: string; a: string }>;
}

// Honesty rule: no native HubSpot/Salesforce/Zapier/Intercom/Calendly
// integration exists. Built reality is generic signed lead webhooks
// (lead.captured / lead.qualified, Settings -> Webhooks), Slack lead alerts
// (Settings -> Notifications), email alerts, the REST API, and in-chat
// booking *requests* the team confirms (email reminders sent for confirmed bookings with consent).
// Each entry describes only that route.
const integrations: Record<string, IntegrationData> = {
  hubspot: {
    name: 'HubSpot (via webhook)',
    icon: '\u{1F7E0}',
    description: 'BurFlow has no native HubSpot integration and does not create or update HubSpot contacts, deals, or workflows itself. It can send captured/qualified lead events by signed webhook to an endpoint or automation you configure, which can then write to HubSpot.',
    benefits: [
      'Lead events (lead.captured, lead.qualified) sent to an endpoint you control',
      'Your automation decides what becomes a HubSpot contact or deal',
      'Signed webhook deliveries with retry and delivery history',
      'No manual copying of leads out of BurFlow',
    ],
    setupSteps: [
      'Create the receiving side first: your own endpoint, a HubSpot workflow webhook (if your HubSpot plan supports it), or an automation tool such as a Zapier catch hook',
      'In BurFlow, go to Settings → Webhooks and add that URL',
      'Choose lead.captured and/or lead.qualified, and save the signing secret',
      'Map the lead fields to HubSpot properties in your receiving automation — BurFlow has no field-mapping screen',
    ],
    useCases: [
      { title: 'Lead routing you control', description: 'A qualified-lead webhook hits your automation, which creates the HubSpot contact/deal and assigns an owner using your rules.' },
      { title: 'Demo-request follow-up', description: 'Booking requests land in the BurFlow lead inbox for your team to confirm; the lead webhook can also notify your automation so follow-up starts promptly.' },
    ],
    faqs: [
      { q: 'Is this a native HubSpot integration?', a: 'No. There is no Connect HubSpot button, OAuth flow, or automatic contact/deal sync in BurFlow. The connection is a generic webhook to a receiver you configure.' },
      { q: 'Does data sync in real time, and can I filter which leads sync?', a: 'Webhook events fire when a lead is captured or qualifies. BurFlow does not offer lead-score or intent filters for webhooks — filtering happens in your receiving automation.' },
    ],
  },
  salesforce: {
    name: 'Salesforce (via webhook)',
    icon: '\u2601\uFE0F',
    description: 'BurFlow has no native Salesforce integration and never writes to Salesforce itself. It can send captured/qualified lead events by signed webhook to your own endpoint or automation, which can then create Salesforce leads.',
    benefits: [
      'Lead events (lead.captured, lead.qualified) sent to an endpoint you control',
      'Your middleware decides lead vs contact, assignment, and dedupe rules',
      'Signed webhook deliveries with retry and delivery history',
      'Conversation and qualification context stays in BurFlow; the lead payload carries the lead fields',
    ],
    setupSteps: [
      'Build the receiving side: your own service, a Salesforce Flow/automation that accepts webhooks, or an automation tool',
      'In BurFlow, go to Settings → Webhooks and add that URL',
      'Choose lead.captured and/or lead.qualified, and save the signing secret',
      'Map BurFlow lead fields to Salesforce fields in your receiver — there is no credential entry or field mapping in BurFlow',
    ],
    useCases: [
      { title: 'Enterprise lead capture', description: 'A qualified visitor becomes a lead in BurFlow, the webhook notifies your receiver, and your receiver creates the Salesforce lead with your assignment rules.' },
    ],
    faqs: [
      { q: 'Does BurFlow support Salesforce Classic/Lightning or custom fields?', a: 'BurFlow does not connect to Salesforce directly, so editions and custom fields are handled entirely by your receiving automation, which can map the webhook payload however you need.' },
      { q: 'Will BurFlow create Opportunities or trigger Salesforce flows?', a: 'No. BurFlow only sends the lead webhook; anything that happens in Salesforce is done by your receiver.' },
    ],
  },
  slack: {
    name: 'Slack lead alerts',
    icon: '\u{1F4AC}',
    description: 'BurFlow can post a lead alert to Slack through an incoming-webhook URL you paste in Settings → Notifications. That is the whole Slack feature: lead alerts, not a Slack app, handover channel, or daily summary.',
    benefits: [
      'Slack alert when a lead is captured or qualifies, subject to your notification threshold',
      'Lead details in the alert so the team can follow up fast',
      'Works alongside email lead alerts',
    ],
    setupSteps: [
      'Create an incoming webhook in your Slack workspace for the channel that should get lead alerts',
      'Paste the webhook URL in BurFlow Settings → Notifications (Slack Webhook URL)',
      'Choose your lead-alert threshold and save',
    ],
    useCases: [
      { title: 'Sales team alerts', description: 'A visitor qualifies on your pricing page and the sales channel gets a Slack lead alert with the lead details.' },
    ],
    faqs: [
      { q: 'Can I pick different channels or formats per event?', a: 'No. There is one Slack webhook URL for lead alerts, with a fixed alert format. Booking, handoff, and daily-summary Slack messages are not sent.' },
      { q: 'Does this work with any Slack channel?', a: 'Yes — whichever channel your incoming-webhook URL points at.' },
    ],
  },
  zapier: {
    name: 'Zapier (via webhook)',
    icon: '\u26A1',
    description: 'There is no BurFlow app in the Zapier directory and no Zapier triggers to pick. What works: create a Zap with a Webhooks by Zapier catch hook, then point a BurFlow lead webhook at that catch-hook URL.',
    benefits: [
      'Lead events (lead.captured, lead.qualified) delivered to your Zapier catch hook',
      'From there, your Zap can write to Sheets, a CRM, or any app you connect in Zapier',
      'Signed deliveries with retry and delivery history on the BurFlow side',
    ],
    setupSteps: [
      'In Zapier, create a Zap with the Webhooks by Zapier “Catch Hook” trigger and copy its URL',
      'In BurFlow, go to Settings → Webhooks and add the catch-hook URL',
      'Choose lead.captured and/or lead.qualified',
      'Finish the Zap actions in Zapier (for example, create a CRM contact or a Sheet row)',
    ],
    useCases: [
      { title: 'Lead logging', description: 'Every captured lead webhook reaches your Zap, which appends it to a Google Sheet.' },
      { title: 'CRM sync via your Zap', description: 'Your Zap creates the contact in HubSpot, Pipedrive, or another CRM you connect — BurFlow itself does not sync to any CRM.' },
    ],
    faqs: [
      { q: 'What BurFlow triggers exist in Zapier?', a: 'None — there is no BurFlow Zapier app. The trigger is a generic catch hook receiving lead.captured / lead.qualified webhooks. Demo-booked and conversation events are not emitted.' },
      { q: 'Do I need a paid Zapier plan?', a: 'That depends on your Zap (multi-step Zaps and some apps need a paid Zapier plan). BurFlow only sends the webhook.' },
    ],
  },
  intercom: {
    name: 'Intercom (via webhook)',
    icon: '\u{1F535}',
    description: 'BurFlow does not hand conversations off to Intercom, tag Intercom contacts, or transfer conversation history. A lead webhook can notify your own system when a lead is captured or qualifies; the conversation itself stays in BurFlow.',
    benefits: [
      'Lead events (lead.captured, lead.qualified) to an endpoint or automation you configure',
      'Your automation can create or update records in Intercom or elsewhere',
      'Human handoff requests are captured in BurFlow for your team',
    ],
    setupSteps: [
      'Create the receiving side: your own endpoint or an automation tool that writes to Intercom',
      'In BurFlow, go to Settings → Webhooks and add that URL',
      'Choose lead.captured and/or lead.qualified, and save the signing secret',
    ],
    useCases: [
      { title: 'Notify your support stack', description: 'A qualified lead webhook alerts your automation, which can open a task or record in the tool your team already watches.' },
    ],
    faqs: [
      { q: 'Does the conversation move into Intercom?', a: 'No. There is no Intercom token entry, handoff rule, or history transfer in BurFlow.' },
      { q: 'Does this replace Intercom?', a: 'No — and it does not integrate with it natively either. BurFlow qualifies visitors and captures leads/requests on your website; Intercom remains a separate tool.' },
    ],
  },
  calendly: {
    name: 'Calendly & booking requests',
    icon: '\u{1F4C5}',
    description: 'BurFlow has no Calendly embed, booking-link setting, or calendar sync, and it cannot check availability or prevent double-booking. What it does: take a demo/appointment/table request in chat (name, contact, preferred date/time) for your team to confirm, and share a booking link if you put one in your knowledge base.',
    benefits: [
      'In-chat booking requests with preferred date/time, collected conversationally',
      'Requests land in the lead inbox; your team confirms or suggests another time',
      'Confirmed bookings export as a calendar (.ics) file your calendar app can import',
      'If your knowledge base contains your Calendly (or similar) link, answers can share it',
    ],
    setupSteps: [
      'Nothing to connect: booking requests work in the widget as a request flow',
      'Optionally add your Calendly link to your website/knowledge base so grounded answers can share it',
      'Confirm or decline requests in the BurFlow lead inbox, then download the .ics file if you want it on a calendar',
    ],
    useCases: [
      { title: 'Demo requests without a form', description: 'A visitor asks for a demo, BurFlow collects name, contact, and preferred time, and clearly tells them it is a request until your team confirms.' },
    ],
    faqs: [
      { q: 'Are reminders sent to the visitor?', a: 'Email reminders are sent automatically 24h and 1h before a confirmed booking, in the booking timezone, when the visitor gave booking contact consent and email sending is configured. There are no SMS reminders, and phone-only visitors get no email reminder — the lead inbox shows each reminder\'s real status, and the .ics export still lets a calendar app fire its own alarms.' },
      { q: 'Can visitors pick a real available slot?', a: 'Not inside BurFlow — there is no availability check. For real slot picking, share your Calendly/Cal.com link via your knowledge base and let that tool handle scheduling.' },
    ],
  },
};

export default function IntegrationArticle() {
  const { slug } = useParams<{ slug: string }>();
  const data = slug ? integrations[slug] : undefined;

  if (!data) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold">Integration not found</h1>
          <Link to="/integrations" className="mt-4 inline-block text-[var(--color-accent-600)]">
            \u2190 Back to integrations
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <SEO
        title={`${data.name} Integration | BurFlow + ${data.name}`}
        description={`${data.description}`}
        canonicalPath={`/integrations/${slug}`}
      />
      <article className="mx-auto max-w-3xl px-6 pt-24 pb-20">
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
          <Link to="/integrations" className="text-sm text-[var(--color-neutral-400)] hover:text-[var(--color-accent-600)]">
            \u2190 All integrations
          </Link>

          <div className="mt-6 flex items-center gap-4">
            <span className="text-5xl">{data.icon}</span>
            <div>
              <h1 className="text-4xl font-bold tracking-tight text-[var(--color-neutral-900)]">
                BurFlow + {data.name}
              </h1>
              <p className="mt-2 text-lg text-[var(--color-neutral-500)]">{data.description}</p>
            </div>
          </div>

          {/* Benefits */}
          <h2 className="mt-12 text-2xl font-bold text-[var(--color-neutral-900)]">What actually works</h2>
          <ul className="mt-6 space-y-3">
            {data.benefits.map((benefit) => (
              <li key={benefit} className="flex gap-3 text-[var(--color-neutral-700)]">
                <svg className="mt-1 h-5 w-5 shrink-0 text-[var(--color-accent-600)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M20 6L9 17l-5-5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>{benefit}</span>
              </li>
            ))}
          </ul>

          {/* Setup steps */}
          <h2 className="mt-12 text-2xl font-bold text-[var(--color-neutral-900)]">How to set up</h2>
          <ol className="mt-6 space-y-4">
            {data.setupSteps.map((step, i) => (
              <li key={i} className="flex gap-4">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-600)] text-sm font-bold text-white">
                  {i + 1}
                </span>
                <span className="pt-1 text-[var(--color-neutral-700)]">{step}</span>
              </li>
            ))}
          </ol>

          {/* Use cases */}
          <h2 className="mt-12 text-2xl font-bold text-[var(--color-neutral-900)]">Use cases</h2>
          <div className="mt-6 space-y-4">
            {data.useCases.map((uc) => (
              <div key={uc.title} className="rounded-2xl border border-[var(--color-neutral-200)] bg-white p-6">
                <h3 className="font-semibold text-[var(--color-neutral-900)]">{uc.title}</h3>
                <p className="mt-2 text-[var(--color-neutral-500)]">{uc.description}</p>
              </div>
            ))}
          </div>

          {/* FAQs */}
          <h2 className="mt-12 text-2xl font-bold text-[var(--color-neutral-900)]">Frequently Asked Questions</h2>
          <div className="mt-6 divide-y divide-[var(--color-neutral-200)] border-y border-[var(--color-neutral-200)]">
            {data.faqs.map((faq) => (
              <details key={faq.q} className="group py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-base font-semibold text-[var(--color-neutral-900)]">
                  {faq.q}
                  <span className="text-[var(--color-accent-600)] transition-transform group-open:rotate-45">+</span>
                </summary>
                <p className="mt-3 text-[var(--color-neutral-600)]">{faq.a}</p>
              </details>
            ))}
          </div>

          {/* CTA */}
          <div className="mt-14 rounded-2xl bg-[var(--color-accent-600)] p-8 text-center">
            <h2 className="text-2xl font-bold text-white">Try BurFlow</h2>
            <p className="mt-2 text-white/80">Scan your website, add the widget, and route leads by webhook.</p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link
                to="/signup"
                className="inline-flex h-11 items-center justify-center rounded-full bg-white px-6 text-sm font-semibold text-[var(--color-accent-600)] transition-all hover:-translate-y-0.5 hover:shadow-lg"
              >
                Get started free
              </Link>
              <Link
                to="/"
                className="inline-flex h-11 items-center justify-center rounded-full border border-white/30 px-6 text-sm font-semibold text-white transition-all hover:-translate-y-0.5 hover:shadow-md"
              >
                Scan my website
              </Link>
            </div>
          </div>
        </motion.div>
      </article>
    </>
  );
}
