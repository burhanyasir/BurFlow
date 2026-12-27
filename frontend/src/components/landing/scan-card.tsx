import { Check } from './primitives';
import { progressAttrs } from '../../hooks/progressCore';
import { pathLabelSegments } from '../../lib/visitor-labels-core';

export type ScanStatus = 'idle' | 'scanning' | 'done' | 'error';

export interface ScanStage {
  id: string;
  label: string;
  progress: number;
  detail?: string;
  state: 'done' | 'active';
}

export interface ScanResult {
  pages: number;
  pagesDiscovered?: number;
  products: number;
  services: number;
  pricing: number;
  faqs: number;
  intents: number;
}

export interface ScanPolicy {
  key: string;
  label: string;
  found: boolean;
  path?: string;
}

export interface ScanDetails {
  name: string;
  description: string;
  pages: string[];
  products: string[];
  services: string[];
  headings: string[];
  pricingPages?: string[];
  faqQuestions?: string[];
  buyerSignals?: string[];
  policies?: ScanPolicy[];
  sampleQuestions?: string[];
  gaps?: string[];
  readinessFactors?: string[];
  failedPages?: Array<{ path: string; code: string }>;
}

export interface ScanCardProps {
  status: ScanStatus;
  stage: string;
  stages?: ScanStage[];
  progress: number;
  url: string;
  result: ScanResult | null;
  details: ScanDetails | null;
  error?: string | null;
  onRestart: () => void;
  readiness?: number;
  signupUrl?: string;
}

const idleStats = [
  { label: 'Pages scanned', value: '—' },
  { label: 'Products found', value: '—' },
  { label: 'Policies found', value: '—' },
];

function Chips({ title, items, tone = 'muted', pathItems = false }: { title: string; items: string[]; tone?: 'muted' | 'primary' | 'success'; pathItems?: boolean }) {
  if (items.length === 0) return null;
  const cls =
    tone === 'primary'
      ? 'bg-primary/8 text-primary border-primary/15'
      : tone === 'success'
        ? 'bg-success/10 text-success border-success/20'
        : 'bg-surface-2 text-muted-foreground border-hairline';
  return (
    <div className="mt-4">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{title}</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {items.map((item, i) => (
          <span key={i} className={`inline-block max-w-full truncate rounded-md border px-2 py-0.5 text-xs ${cls}`} title={item}
            dir={pathItems ? 'ltr' : undefined}>
            {/* fe0553: product/service prose in a first-strong <bdi>;
                page-path chips per-segment in an LTR run (fe0453)
                so Arabic slugs cannot visually reverse. */}
            {pathItems
              ? pathLabelSegments(item).map((seg, j) => (seg.separator
                ? <span key={j}>{seg.text}</span>
                : <bdi key={j}>{seg.text}</bdi>))
              : <bdi>{item}</bdi>}
          </span>
        ))}
      </div>
    </div>
  );
}

export function ScanCard({ status, stage, stages = [], progress, url, result, details, error, onRestart, readiness, signupUrl }: ScanCardProps) {
  const policiesFound = details?.policies?.filter((p) => p.found).length;
  const scanBar = progressAttrs(Math.round(progress), 100, 'Website scan progress');
  // Readiness label + % adjacent; bar decorative, idle/unknown => no
  // fake 0% fill under "Scan to see".
  const readinessBar = progressAttrs(
    status === 'done' && readiness !== undefined ? readiness : -1, 100, undefined, true);
  const liveStats = result
    ? [
        { label: 'Pages scanned', value: `${result.pages}` },
        { label: 'Pages discovered', value: `${result.pagesDiscovered ?? result.pages}` },
        { label: 'Products found', value: `${result.products}` },
        { label: 'Prices found', value: `${result.pricing}` },
        { label: 'Policies found', value: policiesFound !== undefined ? `${policiesFound}` : '—' },
        { label: 'FAQs detected', value: `${result.faqs}` },
      ]
    : null;

  return (
    <div className="rounded-2xl border border-hairline bg-surface p-6 shadow-lift md:p-8" aria-live="polite">
      <div className="flex items-center justify-between">
        <p className="eyebrow">
          {status === 'idle' ? 'Live scan preview' : status === 'scanning' ? 'Scanning your site' : status === 'error' ? 'Scan could not finish' : 'Scan complete'}
        </p>
        {status === 'idle' && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-success">
            <span className="size-1.5 rounded-full bg-success" />
            Ready
          </span>
        )}
        {status === 'scanning' && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
            <span className="size-1.5 animate-pulse rounded-full bg-primary" />
            {Math.round(scanBar.pct ?? 0)}%
          </span>
        )}
        {status === 'done' && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-success">
            <Check className="size-3.5" />
            Based on pages actually read
          </span>
        )}
        {status === 'error' && (
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-destructive">Not scanned</span>
        )}
      </div>

      {/* fe0632: the scanned URL is visitor-typed and may carry an
          Arabic host/path; per-segment <bdi> in an LTR run (fe0453)
          keeps segment order = URL order instead of visually
          swapping around the slashes. */}
      <p className="mt-3 truncate font-display text-lg font-semibold" dir="ltr">
        {pathLabelSegments(status === 'idle' ? 'https://yourcompany.com/' : url).map((seg, i) => (seg.separator
          ? <span key={i}>{seg.text}</span>
          : <bdi key={i}>{seg.text}</bdi>))}
      </p>

      {status === 'scanning' && (
        <div className="mt-6">
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" {...scanBar.attrs}>
            <div className="h-full rounded-full bg-primary motion-safe:transition-all motion-safe:duration-300" style={{ width: `${scanBar.pct ?? 0}%` }} />
          </div>
          <ul className="mt-4 space-y-2 text-sm">
            {stages.map((s) => (
              <li key={s.id} className={`flex items-start gap-2.5 ${s.state === 'active' ? 'font-medium text-primary' : 'text-muted-foreground'}`}>
                {s.state === 'done' ? (
                  <Check className="mt-0.5 text-success" />
                ) : (
                  <span className="mt-1.5 size-1.5 shrink-0 animate-pulse rounded-full bg-primary" />
                )}
                <span>
                  {s.label}
                  {s.detail ? <span className="block text-xs font-normal text-muted-foreground">{s.detail}</span> : null}
                </span>
              </li>
            ))}
            {stages.length === 0 && <li className="text-muted-foreground">{stage || 'Connecting…'}</li>}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">Each step appears only when the server has actually done it.</p>
        </div>
      )}

      {status === 'error' && (
        <div className="mt-6 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-4 text-sm">
          <p className="font-semibold text-foreground">We could not read this site, so we learned nothing from it.</p>
          <p className="mt-1 text-muted-foreground">{error || 'The site may block automated access, require JavaScript, or be unreachable.'}</p>
          <p className="mt-2 text-muted-foreground">
            No score is shown because there is nothing to score yet. You can retry, check the URL, or create an account and run the full scan during setup.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            {signupUrl && (
              <a href={signupUrl} className="inline-flex h-10 items-center rounded-full bg-primary px-6 text-sm font-semibold text-primary-foreground transition-all hover:-translate-y-0.5 hover:shadow-glow">
                Create account &amp; scan in setup →
              </a>
            )}
            <button type="button" onClick={onRestart} className="inline-flex h-10 items-center rounded-full border border-hairline px-5 text-sm font-semibold text-foreground transition-colors hover:border-primary/30">
              Try another site
            </button>
          </div>
        </div>
      )}

      {(status === 'idle' || status === 'done') && (
        <>
          <div className="mt-6">
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-muted-foreground">Sales agent readiness</span>
              <span className="font-display font-bold">{status === 'done' && readiness !== undefined ? `${readiness}%` : 'Scan to see'}</span>
            </div>
            <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2">
              {readinessBar.pct !== null && (
                <div
                  className="h-full rounded-full bg-primary motion-safe:transition-all motion-safe:duration-500"
                  style={{ width: `${readinessBar.pct}%` }}
                />
              )}
            </div>
            {/* fe0632: each factor its own first-strong <bdi> with
                the ' · ' separator outside the isolates, so an
                RTL factor (or this line under an RTL page) cannot
                pull the separators/+pts into its level and
                reorder the factor list. */}
            {status === 'done' && details?.readinessFactors && details.readinessFactors.length > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                Scored only from evidence found:{' '}
                {details.readinessFactors.map((factor, i) => (
                  <span key={i}>{i > 0 ? ' · ' : ''}<bdi>{factor}</bdi></span>
                ))}
              </p>
            )}
          </div>

          <dl className={`mt-7 grid gap-4 border-y border-hairline py-5 ${liveStats ? 'grid-cols-3 sm:grid-cols-6' : 'grid-cols-3'}`}>
            {(liveStats ?? idleStats).map((s) => (
              <div key={s.label}>
                <dt className="text-[11px] uppercase tracking-wider text-muted-foreground">{s.label}</dt>
                <dd className="mt-1 font-display text-2xl font-bold">{s.value}</dd>
              </div>
            ))}
          </dl>
        </>
      )}

      {status === 'done' && details && (
        <div className="mt-5 rounded-xl border border-success/30 bg-success/10 px-4 py-3 text-sm">
          {/* fe0553: name/description are business-supplied prose;
              separate <bdi> isolates keep an Arabic name and a
              mixed description from reordering into each other. */}
          <span className="font-semibold text-foreground"><bdi>{details.name}</bdi></span>{' '}
          <span className="text-muted-foreground"><bdi>{details.description}</bdi></span>
        </div>
      )}

      {status === 'done' && details && (
        <>
          <Chips title="Products found" items={details.products.slice(0, 6).map((p) => p.slice(0, 60))} tone="primary" />
          <Chips title="Services found" items={details.services.slice(0, 6).map((s) => s.slice(0, 60))} tone="primary" />

          {details.policies && details.policies.length > 0 && (
            <div className="mt-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Policies &amp; key pages</p>
              <ul className="mt-1.5 grid gap-1 text-sm sm:grid-cols-2">
                {details.policies.map((pol) => (
                  <li key={pol.key} className="flex items-center gap-2">
                    {pol.found ? <Check className="text-success" /> : <span className="size-4 shrink-0 text-center text-muted-foreground">—</span>}
                    <span className={pol.found ? 'text-foreground' : 'text-muted-foreground'}>
                      {pol.label}
                      {pol.found && pol.path ? (
                        <span className="text-xs text-muted-foreground">
                          {' ('}
                          {/* Path label: per-segment bdi in an LTR run so an
                              Arabic policy path cannot visually reverse
                              inside the parentheses (fe0453). */}
                          <span dir="ltr">
                            {pathLabelSegments(pol.path).map((seg, i) => (seg.separator
                              ? <span key={i}>{seg.text}</span>
                              : <bdi key={i}>{seg.text}</bdi>))}
                          </span>
                          {')'}
                        </span>
                      ) : pol.found ? '' : ' — not found'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {details.sampleQuestions && details.sampleQuestions.length > 0 && (
            <div className="mt-5 rounded-xl border border-hairline bg-surface-2/60 px-4 py-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Questions your agent can already answer</p>
              <ul className="mt-2 space-y-1.5 text-sm text-foreground">
                {details.sampleQuestions.map((q, i) => (
                  <li key={i} className="flex gap-2.5">
                    <Check className="mt-0.5 text-primary" />
                    <span>“<bdi>{q}</bdi>”</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {details.gaps && details.gaps.length > 0 && (
            <div className="mt-4 rounded-xl border border-accent/30 bg-accent/5 px-4 py-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Gaps to fix</p>
              <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
                {details.gaps.map((g, i) => (
                  <li key={i} dir="auto">{g}</li>
                ))}
              </ul>
            </div>
          )}

          <Chips title="Pages read in this preview" items={details.pages.slice(0, 8)} pathItems />
        </>
      )}

      {status === 'idle' && (
        <>
          <p className="mt-6 text-sm font-semibold">What the scan shows you</p>
          <ul className="mt-3 space-y-2.5 text-sm text-muted-foreground">
            {[
              'Pages, products, prices and policies actually found on your site',
              'Sample questions your sales agent can answer from that content',
              'Honest gaps — what is missing, with no invented score',
            ].map((t) => (
              <li key={t} className="flex gap-2.5">
                <Check className="mt-0.5 text-primary" />
                <span>{t}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {status === 'done' && (
        <div className="mt-6 flex flex-wrap gap-3">
          {signupUrl && (
            <a
              href={signupUrl}
              className="inline-flex h-10 items-center rounded-full bg-primary px-6 text-sm font-semibold text-primary-foreground transition-all hover:-translate-y-0.5 hover:shadow-glow"
            >
              Create my sales agent →
            </a>
          )}
          <button
            type="button"
            onClick={onRestart}
            className="inline-flex h-10 items-center rounded-full border border-hairline px-5 text-sm font-semibold text-foreground transition-colors hover:border-primary/30"
          >
            Scan another site
          </button>
          <p className="w-full text-xs text-muted-foreground">Your website URL is carried into signup, so setup starts with this site already filled in.</p>
        </div>
      )}
    </div>
  );
}
