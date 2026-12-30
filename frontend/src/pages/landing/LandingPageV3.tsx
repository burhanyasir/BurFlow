import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { ArrowRight } from 'lucide-react';
import { SEO } from '../../components/SEO';
import { CTA, Check, Eyebrow, Pill } from '../../components/landing/primitives';
import { ScanCard, type ScanStatus, type ScanResult, type ScanDetails, type ScanStage } from '../../components/landing/scan-card';
import { Reveal } from '../../components/landing/reveal';
import { SiteHeader } from '../../components/landing/SiteHeader';
import { SiteFooter } from '../../components/landing/SiteFooter';
import { WidgetLauncher } from '../../components/landing/WidgetLauncher';
import { ExitIntentPopup } from '../../components/landing/ExitIntentPopup';
import { RatingProof, TrustMarquee } from '../../components/landing/social';
import { StickyCta } from '../../components/landing/sticky-cta';
import { initAnalytics, track, trackOnce } from '../../lib/analytics';
import { apiClient, API_BASE } from '../../lib/api-client';
import { publicFetchJson } from '../../lib/public-fetch-core';
import { idleTimeoutSignal, PUBLIC_LEAD_TIMEOUT_MS } from '../../lib/poll-guard-core';
import { getActiveTools } from '../../data/toolsData';
import { ToolIcon } from '../tools/toolIcons';
import { SITE_URL } from '../../lib/site';
import { BURFLOW_PLANS, ANNUAL_SAVINGS_PERCENT } from '../../lib/plans';
import { parsePlanIntent, signupPathForPlan } from '../../lib/plan-intent';

// Preview-scan stream idle bound (lat0753-1230): generous for a
// cold-wake backend before the first byte and the server's stage
// gaps (homepage fetch 6s, sub-pages/catalogue 5s), reset by every
// received chunk — only a truly hung socket trips it, settling into
// the JSON fallback instead of leaving the scan spinning forever.
const PREVIEW_SCAN_IDLE_TIMEOUT_MS = 45_000;

const toolHighlights = getActiveTools().filter((tool) =>
  ['lead-leak-calculator', 'chatbot-roi-calculator', 'ai-prompt-generator', 'document-to-markdown'].includes(tool.slug)
);

const outcomes = [
  {
    k: 'Understand your offer',
    v: 'BurFlow extracts your products, pricing, and service details from the site — no manual training, no spreadsheets.',
  },
  {
    k: 'Qualify every visitor',
    v: 'It recommends the right plan, flags buying intent, and moves people toward the best next step.',
  },
  {
    k: 'Capture demand now',
    v: 'Anonymous traffic becomes demo requests and warm leads while the intent is still hot — your team confirms each request.',
  },
];

const proof = [
  { n: 'Scan', l: 'your site to learn products, pricing, and services' },
  { n: 'Qualify', l: 'visitor intent before the handoff to your team' },
  { n: 'Capture', l: 'leads and demo requests from site visitors' },
];

// Capability highlights, not customer testimonials — no invented quotes or people.
const highlights = [
  {
    q: 'Answers grounded in your own website content — products, pricing, and services — instead of generic replies.',
    a: 'Grounded answers',
    r: 'From your site content',
  },
  {
    q: 'Guided next steps for visitors: compare options, qualify intent, and move toward a demo or purchase.',
    a: 'Guided conversion',
    r: 'Built into every conversation',
  },
];

const steps = [
  { n: '01', t: 'Scan', d: 'BurFlow reads your website and identifies products, pricing, and buyer paths.' },
  { n: '02', t: 'Understand', d: 'The agent learns your offer and how to guide each visitor to the right next step.' },
  { n: '03', t: 'Convert', d: 'Visitors get smart suggestions, product guidance, and a clear path to request a demo your team confirms.' },
  { n: '04', t: 'Measure', d: 'You see higher intent, better qualification, and clearer conversion signals.' },
];

const compare = [
  {
    t: 'BurFlow',
    d: 'An autonomous AI sales agent that scans your live website, understands products and pricing, and guides every visitor to a demo or purchase.',
    good: true,
  },
  {
    t: 'Generic assistant widget',
    d: 'Depends on manual setup, misses pricing context, and leaves visitors with generic answers instead of a real next step.',
  },
  {
    t: 'Manual knowledge base',
    d: 'Needs constant updating and still fails to feel proactive at the exact moment a visitor is deciding.',
  },
  {
    t: 'Custom build',
    d: 'Costs more, takes longer, and delays the month your website could have been generating pipeline.',
  },
];

const plans = BURFLOW_PLANS;

const faqs = [
  {
    q: 'How long does setup really take?',
    a: 'Run a website scan, add one snippet to your site, and your AI sales agent starts qualifying and guiding visitors from your own content.',
  },
  {
    q: 'What does BurFlow learn from my site?',
    a: 'Your product pages, pricing, services, and FAQs — so it can recommend the right offer, answer common objections, and qualify visitors.',
  },
  {
    q: 'Do I need to upload documents?',
    a: 'No. Your website is the primary source. Documents are optional and only help when you want richer context.',
  },
  {
    q: 'Is my data used for training?',
    a: 'Never. Your content stays yours and is used only to answer your visitors.',
  },
];

const softwareApplicationSchema = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'BurFlow',
  url: SITE_URL,
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web',
  description:
    'BurFlow is an autonomous AI sales agent platform that scans your website, learns your products and pricing, qualifies visitors in real time, and captures demo requests for your team to confirm.',
  offers: {
    '@type': 'Offer',
    price: '0',
    priceCurrency: 'USD',
    description: 'Free tier — try it on one site',
  },
  publisher: {
    '@type': 'Organization',
    name: 'BurFlow',
    url: SITE_URL,
  },
  featureList: [
    'Autonomous website scan and offer extraction',
    'AI visitor qualification and buying-intent detection',
    'Grounded, site-specific answers for every visitor',
    'Demo-request capture (your team confirms) and lead capture',
    'Human handover and conversation analytics',
  ],
};

const faqSchema = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: [
    {
      '@type': 'Question',
      name: 'How does BurFlow qualify visitors?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'BurFlow scans your website, learns your products and pricing, and uses buying-intent detection to recommend the right plan and flag visitor intent in real time.',
      },
    },
    {
      '@type': 'Question',
      name: 'What pricing plans does BurFlow offer?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'BurFlow offers Free ($0/mo, 100 conversations/mo), Starter ($29/mo or $278/yr), Pro ($49/mo or $470/yr), and Advanced ($99/mo or $950/yr).',
      },
    },
    {
      '@type': 'Question',
      name: 'How long does it take to set up BurFlow?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Setup is a website scan plus one widget snippet pasted into your website; then BurFlow can start qualifying visitors from your own content.',
      },
    },
    {
      '@type': 'Question',
      name: 'Does BurFlow use my data for training?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'No. BurFlow answers are grounded in your own website content only. Your data is never used to train the model.',
      },
    },
    {
      '@type': 'Question',
      name: 'Can I humanly hand off conversations?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Yes. BurFlow can request a handover and pass the conversation to your team, who follow up with the visitor.',
      },
    },
  ],
};

export default function LandingPageV3() {
  const sectionsRef = useRef<HTMLElement | null>(null);
  const [scan, setScan] = useState<{ status: ScanStatus; stage: string; progress: number; url: string }>({
    status: 'idle',
    stage: '',
    progress: 0,
    url: 'https://yourcompany.com/',
  });
  const [scanStages, setScanStages] = useState<ScanStage[]>([]);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [scanDetails, setScanDetails] = useState<ScanDetails | null>(null);
  const [scanReadiness, setScanReadiness] = useState<number | undefined>(undefined);
  const [scanError, setScanError] = useState<string | null>(null);
  const [annualBilling, setAnnualBilling] = useState(false);
  const [checkoutConfigured, setCheckoutConfigured] = useState(false);

  const startScan = useCallback(async (raw: string) => {
    const trimmed = (raw || '').trim();
    if (!trimmed || trimmed === 'https://') {
      setScan({ status: 'error', stage: '', progress: 0, url: trimmed || 'your website' });
      setScanError('Enter your website URL first — for example https://yourcompany.com');
      setScanResult(null); setScanDetails(null); setScanReadiness(undefined); setScanStages([]);
      return;
    }
    let url = trimmed;
    if (!url.startsWith('http')) url = 'https://' + url;
    try { new URL(url); } catch {
      setScan({ status: 'error', stage: '', progress: 0, url });
      setScanError('That does not look like a valid website URL.');
      setScanResult(null); setScanDetails(null); setScanReadiness(undefined); setScanStages([]);
      return;
    }
    setScan({ status: 'scanning', stage: 'Connecting…', progress: 0, url });
    setScanStages([]);
    setScanResult(null);
    setScanDetails(null);
    setScanReadiness(undefined);
    setScanError(null);
    track('scan_submit');
    apiClient.post('/public/leads', { source: 'scan', websiteUrl: url }, { timeoutMs: PUBLIC_LEAD_TIMEOUT_MS }).catch(() => {});
    document.getElementById('scan-preview')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    type ScanData = {
      ok?: boolean;
      title?: string; description?: string; headings?: string[];
      products?: string[]; services?: string[]; paragraphs?: string[];
      links?: string[]; subPages?: string[];
      error?: { code: string; message: string };
      pricing?: { hasPricing: boolean; priceCount: number; prices: string[]; pricingHeadings: string[]; pricingPages: string[] };
      faq?: { count: number; questions: string[]; hasFaqSection: boolean };
      buyerIntents?: { count: number; signals: string[] };
      pageCount?: number; pagesScanned?: number; pagesDiscovered?: number;
      scannedPages?: Array<{ path: string; title: string }>;
      failedPages?: Array<{ path: string; code: string }>;
      catalogCount?: number;
      policies?: ScanDetails['policies'];
      sampleQuestions?: string[]; gaps?: string[];
      readiness?: { score: number; factors: string[] };
    };

    const applyResult = (data: ScanData) => {
      if (data.ok === false || data.error) {
        setScan((prev) => ({ ...prev, status: 'error', stage: '', progress: 0 }));
        setScanError(data.error?.message || 'The site could not be read.');
        setScanResult(null); setScanDetails(null); setScanReadiness(undefined);
        trackOnce('scan_failed');
        return;
      }
      const products = data.products || [];
      setScanResult({
        pages: data.pagesScanned ?? data.pageCount ?? 0,
        pagesDiscovered: data.pagesDiscovered,
        products: data.catalogCount && data.catalogCount > 0 ? data.catalogCount : products.length,
        services: (data.services || []).length,
        pricing: data.pricing?.priceCount || 0,
        faqs: data.faq?.count || 0,
        intents: data.buyerIntents?.count || 0,
      });
      setScanReadiness(data.readiness?.score);
      setScanDetails({
        name: data.title || new URL(url).hostname,
        description: data.description || 'Website scanned.',
        pages: (data.scannedPages || []).map((pg) => pg.path),
        products,
        services: data.services || [],
        headings: (data.headings || []).slice(0, 12),
        pricingPages: data.pricing?.pricingPages || [],
        faqQuestions: data.faq?.questions || [],
        buyerSignals: data.buyerIntents?.signals || [],
        policies: data.policies || [],
        sampleQuestions: data.sampleQuestions || [],
        gaps: data.gaps || [],
        readinessFactors: data.readiness?.factors || [],
        failedPages: data.failedPages || [],
      });
      setScan((prev) => ({ ...prev, status: 'done', stage: 'Scan complete', progress: 100 }));
      trackOnce('scan_complete');
    };

    const idle = idleTimeoutSignal(PREVIEW_SCAN_IDLE_TIMEOUT_MS);
    try {
      // Real progress: the server streams a stage event only after it has
      // actually connected / read a page / extracted content. The idle
      // signal bounds silence (hung headers or a stalled stream) so the
      // catch below — and its JSON fallback — always runs eventually.
      const res = await fetch(`${API_BASE}/public/preview-scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ url }),
        signal: idle.signal,
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let settled = false;
      for (;;) {
        const { done, value } = await reader.read();
        idle.touch();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() || '';
        for (const chunk of chunks) {
          const event = chunk.match(/^event: (.+)$/m)?.[1];
          const dataLine = chunk.match(/^data: (.+)$/m)?.[1];
          if (!event || !dataLine) continue;
          const payload = JSON.parse(dataLine);
          if (event === 'stage') {
            setScan((prev) => ({ ...prev, stage: payload.label, progress: payload.progress }));
            setScanStages((prev) => {
              const next: ScanStage[] = prev.map((st) => ({ ...st, state: 'done' }));
              const existing = next.findIndex((st) => st.id === payload.id);
              const entry: ScanStage = { id: payload.id, label: payload.label, progress: payload.progress, detail: payload.detail, state: 'active' };
              if (existing >= 0) next[existing] = entry; else next.push(entry);
              return next;
            });
          } else if (event === 'result') {
            settled = true;
            applyResult(payload as ScanData);
          } else if (event === 'error') {
            settled = true;
            setScan((prev) => ({ ...prev, status: 'error', stage: '', progress: 0 }));
            setScanError(payload.message || 'The scan could not be completed.');
          }
        }
      }
      if (!settled) throw new Error('Scan stream ended without a result');
      idle.cleanup();
    } catch {
      idle.cleanup();
      // One honest retry through the plain JSON endpoint (cold starts can
      // drop the stream); if that fails too, say so — never invent a result.
      // Explicit total bound (lat0753-1230): the scan is read-only, so
      // bounding it cannot double-apply a mutation (lat0453), and an
      // unbounded retry could hang the scan UI the same way.
      try {
        const data = await apiClient.post<ScanData>('/public/preview-scan', { url }, { timeoutMs: 60_000 });
        applyResult(data);
      } catch {
        setScan((prev) => ({ ...prev, status: 'error', stage: '', progress: 0 }));
        setScanError('The scan service could not be reached. Please try again in a moment.');
        setScanResult(null); setScanDetails(null); setScanReadiness(undefined);
      }
    }
  }, []);

  useEffect(() => {
    // Paid CTAs may only read as purchasable when the server confirms
    // checkout is configured; otherwise they are activation requests.
    publicFetchJson<{ checkoutConfigured?: unknown }>(`${API_BASE}/public/billing-config`)
      .then(data => { if (data && data.checkoutConfigured === true) setCheckoutConfigured(true); })
      .catch(() => { /* unknown — keep request wording */ });
    initAnalytics();

    const nodes = document.querySelectorAll<HTMLElement>('[data-section]');
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            trackOnce('section_view', { section: e.target.getAttribute('data-section') });
          }
        }
      },
      { threshold: 0.4 },
    );
    nodes.forEach((n) => io.observe(n));

    const onScroll = () => {
      const pct = Math.round(
        ((window.scrollY + window.innerHeight) / document.body.scrollHeight) * 100,
      );
      for (const m of [25, 50, 75, 100]) {
        if (pct >= m) trackOnce('scroll_depth', { percent: m });
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      io.disconnect();
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  return (
    <div className="landing min-h-screen bg-background">
      <SEO
        title="BurFlow — Autonomous AI Sales Agents That Turn Traffic Into Demo Requests"
        description="BurFlow scans your website, learns your offer, and helps visitors compare options, qualify themselves, and request a demo your team confirms — without dead-end chat."
        canonicalPath="/"
        schema={JSON.stringify(softwareApplicationSchema)}
      />
      <Helmet>
        <script type="application/ld+json">{JSON.stringify(faqSchema)}</script>
      </Helmet>
      {/* Same bypass/landmark structure as PublicLayout (every other
          public page): skip link first, header banner and footer
          contentinfo outside main. Homepage previously nested both
          inside main with no skip link at all. */}
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <SiteHeader />
      <main ref={sectionsRef} id="main-content" tabIndex={-1}>

      {/* ─── Hero ───────────────────────────────────────────────── */}
      <div className="aurora relative overflow-hidden">
        <div className="aurora-layer" />
        <div className="pointer-events-none absolute inset-0 -z-10 grid-fade" />
        <section className="px-6 pb-16 pt-14 md:pt-20">
          <div className="mx-auto grid w-full max-w-6xl items-center gap-14 lg:grid-cols-[1.05fr_0.95fr]">
            <Reveal>
              <span className="inline-flex items-center gap-2 rounded-full border border-hairline bg-surface/80 py-1.5 pl-1.5 pr-4 text-sm shadow-soft backdrop-blur">
                <span className="rounded-full bg-primary px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-primary-foreground">
                  New
                </span>
                <span className="text-muted-foreground">
                  Agents now qualify visitors and capture demo requests
                </span>
              </span>
              <h1 className="mt-5 text-5xl font-bold leading-[0.95] md:text-6xl lg:text-7xl">
                Your website
                <br />
                already has your best
                <br />
                <span className="relative text-primary">
                  salesperson.
                  <svg
                    viewBox="0 0 300 12"
                    aria-hidden
                    preserveAspectRatio="none"
                    className="absolute -bottom-1 left-0 h-2.5 w-full text-success/60"
                  >
                    <path
                      d="M2 8 C 70 2, 150 12, 298 4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="4"
                      strokeLinecap="round"
                    />
                  </svg>
                </span>
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
                BurFlow is your autonomous AI sales agent — a digital sales employee that scans your
                site, learns your offer, and helps visitors compare options, qualify themselves,
                and request a demo around the clock — your team confirms each request.
              </p>

              <div id="scan" className="mt-9 max-w-lg scroll-mt-24">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const input = new FormData(e.currentTarget).get('website');
                    startScan(typeof input === 'string' ? input : '');
                  }}
                  className="flex flex-col gap-3 rounded-2xl border border-hairline bg-surface p-3 shadow-soft sm:flex-row sm:items-center"
                >
                  <input
                    type="url"
                    name="website"
                    onFocus={() => trackOnce('scan_input_focus')}
                    defaultValue="https://"
                    disabled={scan.status === 'scanning'}
                    aria-label="Your website URL"
                    placeholder="https://yourcompany.com"
                    className="h-12 w-full flex-1 rounded-xl bg-transparent px-4 text-base outline-none placeholder:text-muted-foreground/70 disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={scan.status === 'scanning'}
                    className="h-12 shrink-0 rounded-xl bg-primary px-6 text-sm font-semibold text-primary-foreground transition-all hover:-translate-y-0.5 hover:shadow-glow disabled:pointer-events-none disabled:opacity-60"
                  >
                    {scan.status === 'scanning' ? 'Scanning…' : 'Scan my website free'}
                  </button>
                </form>
                <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
                  {['Free scan, no card', 'One snippet to install', 'No training on your data'].map((t) => (
                    <span key={t} className="inline-flex items-center gap-2">
                      <Check className="text-success" />
                      {t}
                    </span>
                  ))}
                </div>
              </div>
              <div className="mt-8">
                <RatingProof />
              </div>
            </Reveal>

            <div id="scan-preview" className="scroll-mt-24">
              <Reveal delay={120}>
                <ScanCard
                  status={scan.status}
                  stage={scan.stage}
                  stages={scanStages}
                  progress={scan.progress}
                  url={scan.url}
                  result={scanResult}
                  details={scanDetails}
                  error={scanError}
                  readiness={scanReadiness}
                  signupUrl={(scan.status === 'done' || scan.status === 'error') && scan.url.startsWith('http') ? `/signup?url=${encodeURIComponent(scan.url)}` : undefined}
                  onRestart={() => {
                    setScan({ status: 'idle', stage: '', progress: 0, url: 'https://yourcompany.com/' });
                    setScanStages([]);
                    setScanResult(null);
                    setScanDetails(null);
                    setScanReadiness(undefined);
                    setScanError(null);
                    document.getElementById('scan')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                />
              </Reveal>
            </div>
          </div>
        </section>

        <div className="mx-auto mb-14 w-full max-w-6xl px-6">
          <p className="mb-5 text-center text-xs uppercase tracking-[0.22em] text-muted-foreground">
            What BurFlow does
          </p>
          <TrustMarquee />
        </div>
      </div>

      {/* ─── Outcomes ───────────────────────────────────────────── */}
      <section className="border-t border-hairline bg-surface-2/60 px-6 py-20 md:py-24">
        <div className="mx-auto w-full max-w-6xl">
          <div data-section="outcomes" />
          <div className="grid gap-10 md:grid-cols-3">
            {outcomes.map((o, i) => (
              <Reveal key={o.k} delay={i * 90}>
                <div className="h-full rounded-2xl border border-hairline bg-surface p-7 shadow-soft transition-all duration-300 hover:-translate-y-1 hover:shadow-lift">
                  <span className="grid size-10 place-items-center rounded-xl bg-accent font-display text-sm font-bold text-accent-foreground">
                    0{i + 1}
                  </span>
                  <h3 className="mt-4 text-xl font-semibold">{o.k}</h3>
                  <p className="mt-3 text-muted-foreground">{o.v}</p>
                </div>
              </Reveal>
            ))}
          </div>
          <div className="mt-12 flex flex-wrap gap-3">
            {['Website-grounded answers', 'Fast rollout', '24/7 lead handling', 'Demo capture built in'].map((t) => (
              <Pill key={t}>{t}</Pill>
            ))}
          </div>
        </div>
      </section>

      {/* ─── Why teams consider BurFlow ───────────────────────────────────── */}
      <section className="border-t border-hairline px-6 py-24 md:py-32">
        <div className="mx-auto grid w-full max-w-6xl gap-14 lg:grid-cols-2">
          <div>
            <Eyebrow>Why teams consider BurFlow</Eyebrow>
            <h2 className="mt-5 text-4xl font-bold leading-tight md:text-5xl">
              Most generic assistants lose the visitor exactly when they were ready to buy.
            </h2>
            <p className="mt-5 text-lg text-muted-foreground">
              BurFlow works as a sales intelligence system grounded in your business and confident
              in the offer at the precise moment someone is deciding whether to trust you.
            </p>
            <ul className="mt-8 space-y-3">
              {[
                'Understands products, pricing, and service tiers automatically',
                'Offers a proactive conversation instead of an empty box',
                'Turns anonymous visits into demo requests and qualified leads',
              ].map((t) => (
                <li key={t} className="flex gap-3 text-foreground">
                  <Check className="mt-1 text-primary" />
                  <span>{t}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="grid gap-4 self-start">
            {proof.map((p, i) => (
              <Reveal key={p.n} delay={i * 100}>
                <div className="rounded-2xl border border-hairline bg-surface p-7 shadow-soft transition-shadow duration-300 hover:shadow-glow">
                  <p className="font-display text-5xl font-bold text-primary">{p.n}</p>
                  <p className="mt-2 text-muted-foreground">{p.l}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ─── How it helps ───────────────────────────────────────── */}
      <section className="border-t border-hairline bg-surface-2/60 px-6 py-24 md:py-32">
        <div className="mx-auto w-full max-w-6xl">
          <Eyebrow>How it helps</Eyebrow>
          <h2 className="mt-5 max-w-2xl text-4xl font-bold leading-tight md:text-5xl">
            Built for conversion, not just chat.
          </h2>
          <div className="mt-12 grid gap-6 md:grid-cols-2">
            {highlights.map((t, i) => (
              <Reveal key={t.a} delay={i * 110} as="figure" className="rounded-2xl border border-hairline bg-surface p-8 shadow-soft transition-transform duration-300 hover:-translate-y-1">
                <blockquote className="font-display text-xl leading-snug">“{t.q}”</blockquote>
                <figcaption className="mt-6 flex items-center gap-3">
                  <span className="grid size-10 place-items-center rounded-full bg-accent font-display font-bold text-accent-foreground">
                    {t.a[0]}
                  </span>
                  <span className="text-sm">
                    <span className="font-semibold">{t.a}</span>
                    <span className="block text-muted-foreground">{t.r}</span>
                  </span>
                </figcaption>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ─── Conversion flow ────────────────────────────────────── */}
      <section className="border-t border-hairline px-6 py-24 md:py-32">
        <div className="mx-auto w-full max-w-6xl">
          <Eyebrow>Conversion flow</Eyebrow>
          <h2 className="mt-5 max-w-2xl text-4xl font-bold leading-tight md:text-5xl">
            From website scan to demo request in one motion.
          </h2>
          <ol className="mt-12 grid gap-px overflow-hidden rounded-2xl border border-hairline bg-hairline md:grid-cols-4">
            {steps.map((s) => (
              <li key={s.n} className="bg-surface p-7">
                <span className="font-display text-sm font-bold text-primary">{s.n}</span>
                <h3 className="mt-3 text-lg font-semibold">{s.t}</h3>
                <p className="mt-2 text-sm text-muted-foreground">{s.d}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ─── Compare ────────────────────────────────────────────── */}
      <section className="border-t border-hairline bg-surface-2/60 px-6 py-24 md:py-32">
        <div className="mx-auto w-full max-w-6xl">
          <Eyebrow>Compare options</Eyebrow>
          <h2 className="mt-5 max-w-2xl text-4xl font-bold leading-tight md:text-5xl">
            Why BurFlow beats the usual options.
          </h2>
          <div className="mt-12 grid gap-5 md:grid-cols-2">
            {compare.map((c) => (
              <div
                key={c.t}
                className={`rounded-2xl border p-7 ${
                  c.good
                    ? 'border-primary/30 bg-accent shadow-soft'
                    : 'border-hairline bg-surface/60'
                }`}
              >
                <h3 className={`text-lg font-semibold ${c.good ? 'text-primary' : ''}`}>{c.t}</h3>
                <p className="mt-2 text-muted-foreground">{c.d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ─── Pricing ────────────────────────────────────────────── */}
      <section id="pricing" className="border-t border-hairline px-6 py-24 md:py-32">
        <div className="mx-auto w-full max-w-6xl">
          <div data-section="pricing" />
          <div className="max-w-2xl">
            <Eyebrow>Simple pricing</Eyebrow>
            <h2 className="mt-5 text-4xl font-bold leading-tight md:text-5xl">
              Start on Free. Request a paid plan when you need more volume.
            </h2>
            <p className="mt-4 text-lg text-muted-foreground">
              Start with a scan and one snippet, then scale when your pipeline grows.
            </p>
            <p className="mt-5 inline-flex items-center gap-2 rounded-full border border-hairline bg-surface px-4 py-2 text-sm shadow-soft">
              <Check className="text-success" />
              <span>
                <span className="font-semibold">Start on the free plan.</span>{' '}
                <span className="text-muted-foreground">Request a paid plan only when you need more volume.</span>
              </span>
            </p>
          </div>
          <div className="mt-10 flex items-center gap-3" role="group" aria-label="Billing period">
            <button
              type="button"
              aria-pressed={!annualBilling}
              onClick={() => setAnnualBilling(false)}
              className={`inline-flex h-10 items-center rounded-full px-5 text-sm font-semibold transition-all ${!annualBilling ? 'bg-primary text-primary-foreground' : 'border border-hairline bg-surface text-foreground'}`}
            >
              Monthly
            </button>
            <button
              type="button"
              aria-pressed={annualBilling}
              onClick={() => setAnnualBilling(true)}
              className={`inline-flex h-10 items-center rounded-full px-5 text-sm font-semibold transition-all ${annualBilling ? 'bg-primary text-primary-foreground' : 'border border-hairline bg-surface text-foreground'}`}
            >
              Annual (save {ANNUAL_SAVINGS_PERCENT}%)
            </button>
          </div>
          <div className="mt-8 grid gap-5 md:grid-cols-2 lg:grid-cols-4">
            {plans.map((p) => (
              <div
                key={p.name}
                className={`relative flex flex-col rounded-2xl border p-7 ${
                  p.popular
                    ? 'border-primary bg-surface shadow-glow lg:-mt-4 lg:pb-11'
                    : 'border-hairline bg-surface transition-all duration-300 hover:-translate-y-1 hover:border-primary/30 hover:shadow-soft'
                }`}
              >
                <h3 className="text-lg font-semibold">{p.name}</h3>
                <p className="mt-4 font-display text-4xl font-bold">
                  ${annualBilling ? p.yearlyPrice : p.monthlyPrice}
                  <span className="text-base font-medium text-muted-foreground">
                    {' '}/ {annualBilling ? 'yr' : 'mo'}
                  </span>
                </p>
                {annualBilling && p.monthlyPrice > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Billed annually (${p.monthlyPrice}/mo on monthly billing)
                  </p>
                )}
                <p className="mt-1 text-sm text-muted-foreground">{p.note}</p>
                <ul className="mt-6 flex-1 space-y-2.5 text-sm">
                  {p.features.map((f) => (
                    <li key={f} className="flex gap-2.5">
                      <Check className="mt-0.5 text-primary" />
                      <span className="text-muted-foreground">{f}</span>
                    </li>
                  ))}
                </ul>
                <Link
                  to={(() => { const intent = parsePlanIntent(p.id, annualBilling ? 'year' : 'month'); return intent ? signupPathForPlan(intent) : '/signup'; })()}
                  onClick={() => track('pricing_cta_click', { plan: p.name, price: annualBilling ? p.yearlyPrice : p.monthlyPrice, billing: annualBilling ? 'annual' : 'monthly' })}
                  className={`mt-7 inline-flex h-11 items-center justify-center rounded-full text-sm font-semibold transition-all hover:-translate-y-0.5 ${
                    p.popular
                      ? 'bg-primary text-primary-foreground'
                      : 'border border-hairline bg-surface text-foreground'
                  }`}
                >
                  {p.id === 'free' || !checkoutConfigured ? p.cta : `Choose ${p.name}`}
                </Link>
                {p.popular && (
                  <p className="mt-3 text-center text-xs text-muted-foreground">
                    For growing sites
                  </p>
                )}
              </div>
            ))}
          </div>
          {!checkoutConfigured && (
            <p className="mt-8 text-center text-sm text-muted-foreground">
              Online checkout is not configured yet — paid plans begin with an activation request
              for owner review and no payment details are collected. Cancellation and refunds:{' '}
              <Link to="/refund" className="underline underline-offset-2 hover:text-foreground">
                Refund &amp; Cancellation Policy
              </Link>
              .
            </p>
          )}
        </div>
      </section>

      {/* ─── FAQ ────────────────────────────────────────────────── */}
      <section className="border-t border-hairline bg-surface-2/60 px-6 py-24 md:py-32">
        <div className="mx-auto grid w-full max-w-6xl gap-12 lg:grid-cols-[0.8fr_1.2fr]">
          <div>
            <Eyebrow>FAQ</Eyebrow>
            <h2 className="mt-5 text-4xl font-bold leading-tight">
              Questions teams ask before launch
            </h2>
          </div>
          <div className="divide-y divide-hairline border-y border-hairline">
            {faqs.map((f) => (
              <details
                key={f.q}
                onToggle={(e) => {
                  if (e.currentTarget.open) track('faq_open', { question: f.q });
                }}
                className="group py-5"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-lg font-semibold">
                  {f.q}
                  <span className="text-primary transition-transform group-open:rotate-45">+</span>
                </summary>
                <p className="mt-3 max-w-2xl text-muted-foreground">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ─── Final CTA ──────────────────────────────────────────── */}
      <section className="border-t border-hairline px-6 py-24 md:py-32">
        <div className="mx-auto w-full max-w-6xl">
          <div data-section="final_cta" />
          <div className="relative overflow-hidden rounded-3xl border border-hairline bg-ink px-8 py-16 text-center shadow-lift md:px-16">
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 opacity-70"
              style={{
                background:
                  'radial-gradient(50% 60% at 20% 0%, color-mix(in oklab, var(--lp-success) 26%, transparent), transparent 70%), radial-gradient(45% 55% at 85% 100%, color-mix(in oklab, var(--lp-primary) 45%, transparent), transparent 70%)',
              }}
            />
            <div className="relative">
              <p className="eyebrow text-primary-foreground/60">Ready to launch</p>
              <h2 className="mx-auto mt-5 max-w-3xl text-4xl font-bold leading-tight text-primary-foreground md:text-5xl">
                Make your website do the selling for you.
              </h2>
              <p className="mx-auto mt-5 max-w-xl text-primary-foreground/70">
                Run a free scan, put your digital sales employee to work, and let visitors find the
                right plan and next step with confidence. Nothing to install beyond one snippet.
              </p>
              <div className="mt-9 flex flex-wrap justify-center gap-3">
                <CTA>Scan my website free</CTA>
                <CTA variant="ghost" href="/docs/widget">
                  Preview the widget
                </CTA>
              </div>
              <p className="mt-5 text-sm text-primary-foreground/50">
                No credit card for the Free plan · No training on your data
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ─── Free Tools ─────────────────────────────────────── */}
      <section className="border-t border-hairline bg-surface-2/60 px-6 py-24 md:py-32">
        <div className="mx-auto w-full max-w-6xl">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div>
              <Eyebrow>Free tools</Eyebrow>
              <h2 className="mt-5 text-4xl font-bold leading-tight">
                Free B2B SaaS growth tools
              </h2>
              <p className="mt-4 max-w-xl text-muted-foreground">
                Calculate your lead leak, model sales-agent ROI, or generate conversion-ready AI
                prompts — all free, no signup required.
              </p>
            </div>
            <Link
              to="/free-tools"
              onClick={() => track('tool_cta_click', { tool_id: 'tools_hub', location: 'landing_section' })}
              className="inline-flex h-11 items-center rounded-full border border-hairline bg-surface px-6 text-sm font-semibold text-foreground transition-all hover:-translate-y-0.5"
            >
              Browse all free tools
              <ArrowRight className="ml-2 h-4 w-4" />
            </Link>
          </div>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {toolHighlights.map((tool) => (
              <Link
                key={tool.slug}
                to={`/tools/${tool.slug}`}
                onClick={() => track('tool_cta_click', { tool_id: tool.slug, location: 'landing_section' })}
                className="group flex flex-col rounded-2xl border border-hairline bg-surface p-6 transition-all hover:-translate-y-0.5 hover:border-foreground/20 hover:shadow-lift"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <ToolIcon name={tool.icon} className="h-5 w-5" />
                </span>
                <h3 className="mt-4 font-semibold">{tool.name}</h3>
                <p className="mt-1.5 flex-1 text-sm text-muted-foreground">
                  {tool.shortDescription}
                </p>
                <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-primary">
                  Use free tool
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      </main>

      <SiteFooter />

      <StickyCta />
      <WidgetLauncher />
      <ExitIntentPopup />
    </div>
  );
}