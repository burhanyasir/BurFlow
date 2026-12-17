import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, Mail, TrendingUp, Wallet } from 'lucide-react';
import { getToolBySlug } from '../../data/toolsData';
import { GenericToolWrapper } from './GenericToolWrapper';
import LeadCaptureModal from '../../components/LeadCaptureModal';
import { track } from '../../lib/analytics';
import { formatNumber } from '../../utils/formatters';
import { estimateLeadLeak } from '../../lib/roi-calculators';

const tool = getToolBySlug('lead-leak-calculator')!;

const trackCalculation = (field: string, value: number) => {
  track('tool_calculated', { tool_id: tool.slug, category: tool.category, field, value });
};

// No sourced benchmark is claimed here: the comparison rate, close rate and
// capture share are the visitor's own editable assumptions (defaults are
// illustrative starting points only), shown beside every result.

const usd = (value: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(Math.round(value));

interface SliderFieldProps {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
}

function SliderField({ label, hint, value, min, max, step, display, onChange }: SliderFieldProps) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-4">
        <label className="text-sm font-semibold text-[var(--color-neutral-900)]">{label}</label>
        <span className="rounded-lg bg-[var(--color-accent-600)]/10 px-2.5 py-1 text-sm font-bold tabular-nums text-[var(--color-accent-700)]">
          {display}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          onChange(Number(e.target.value));
          trackCalculation(label, Number(e.target.value));
        }}
        aria-label={label}
        className="mt-3 w-full cursor-pointer"
        style={{ accentColor: 'var(--color-accent-600)' }}
      />
      <p className="mt-1.5 text-xs text-[var(--color-neutral-400)]">{hint}</p>
    </div>
  );
}

export default function LeadLeakCalculatorPage() {
  const [visitors, setVisitors] = useNumberState(10000);
  const [acv, setAcv] = useNumberState(12000);
  const [qualifiedLeads, setQualifiedLeads] = useNumberState(50);
  const [assumedConversionPct, setAssumedConversionPct] = useNumberState(2);
  const [closeRatePct, setCloseRatePct] = useNumberState(20);
  const [captureSharePct, setCaptureSharePct] = useNumberState(20);
  const [showLeadModal, setShowLeadModal] = useState(false);

  const results = useMemo(
    () =>
      estimateLeadLeak({
        monthlyVisitors: visitors,
        acv,
        currentQualifiedLeadsPerMonth: qualifiedLeads,
        assumedConversionPct,
        closeRatePct,
        captureSharePct,
      }),
    [visitors, acv, qualifiedLeads, assumedConversionPct, closeRatePct, captureSharePct],
  );

  return (
    <GenericToolWrapper
      tool={tool}
      subtitle="Compare your qualified-lead rate with a rate you choose, and model — with your own close-rate and capture assumptions — what closing that gap could be worth. Illustrative only: no benchmark or recovery is promised."
    >
      <div className="grid grid-cols-1 gap-10 lg:grid-cols-2">
        {/* Inputs */}
        <div className="space-y-8">
          <SliderField
            label="Monthly Website Visitors"
            hint="Total unique visitors to your site each month."
            value={visitors}
            min={0}
            max={200000}
            step={500}
            display={formatNumber(visitors)}
            onChange={setVisitors}
          />
          <SliderField
            label="Average Contract Value (ACV)"
            hint="Average annual revenue per closed customer, in USD."
            value={acv}
            min={0}
            max={50000}
            step={500}
            display={usd(acv)}
            onChange={setAcv}
          />
          <SliderField
            label="Current Monthly Qualified Leads"
            hint="Qualified demos / leads your team captures today."
            value={qualifiedLeads}
            min={0}
            max={2000}
            step={5}
            display={formatNumber(qualifiedLeads)}
            onChange={setQualifiedLeads}
          />

          <div className="space-y-8 rounded-2xl border border-dashed border-[var(--color-neutral-300)] p-4">
            <p className="text-sm font-semibold text-[var(--color-neutral-900)]">
              Your assumptions — the result is only as real as these
            </p>
            <SliderField
              label="Assumed visitor → qualified lead rate"
              hint="The rate you want to compare against. Your assumption, not a BurFlow benchmark — set it to a rate you can defend for your market."
              value={assumedConversionPct}
              min={0}
              max={10}
              step={0.1}
              display={`${assumedConversionPct.toFixed(1)}%`}
              onChange={setAssumedConversionPct}
            />
            <SliderField
              label="Assumed qualified-lead close rate"
              hint="Share of qualified leads that become customers. Gap leads are valued only after this rate — never at full ACV."
              value={closeRatePct}
              min={0}
              max={100}
              step={1}
              display={`${closeRatePct}%`}
              onChange={setCloseRatePct}
            />
            <SliderField
              label="Assumed share of the gap you could capture"
              hint="Your assumption about how much of the gap better capture could close. Try 0% to see the no-recovery case."
              value={captureSharePct}
              min={0}
              max={100}
              step={1}
              display={`${captureSharePct}%`}
              onChange={setCaptureSharePct}
            />
            <p className="text-xs leading-relaxed text-[var(--color-neutral-500)]">
              At your assumed {assumedConversionPct.toFixed(1)}% rate you would see{' '}
              <strong className="text-[var(--color-neutral-700)]">
                {formatNumber(results.assumedQualifiedLeadsPerMonth)} qualified leads / mo
              </strong>{' '}
              — you are capturing{' '}
              <strong className={results.captureRatePct >= 100 ? 'text-[var(--color-success-600)]' : 'text-[var(--color-warning-600)]'}>
                {results.captureRatePct.toFixed(0)}%
              </strong>{' '}
              of that. This is an illustrative comparison against your own assumption,
              not a measured loss and not a promised recovery.
            </p>
          </div>
        </div>

        {/* Results */}
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <StatCard
              icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />}
              tone="error"
              label="Illustrative gap value / month"
              value={usd(results.gapValuePerMonth)}
              sub={`${formatNumber(results.gapLeadsPerMonth)} gap leads / mo × ${closeRatePct}% close × ${usd(acv)} ACV`}
            />
            <StatCard
              icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />}
              tone="error"
              label="Illustrative gap value / year"
              value={usd(results.gapValuePerYear)}
              sub={`${formatNumber(results.gapLeadsPerMonth * 12)} gap leads / yr at your assumed ${assumedConversionPct.toFixed(1)}% rate`}
            />
          </div>

          <StatCard
            icon={<TrendingUp className="h-5 w-5" aria-hidden="true" />}
            tone="accent"
            label="Hypothetical recovered revenue (monthly)"
            value={usd(results.hypotheticalRecoveredPerMonth)}
            sub={`Only if ${captureSharePct}% of the gap were captured and ${closeRatePct}% closed — your assumptions, not a BurFlow promise`}
          />

          <StatCard
            icon={<Wallet className="h-5 w-5" aria-hidden="true" />}
            tone="success"
            label="Hypothetical recovered revenue (yearly)"
            value={usd(results.hypotheticalRecoveredPerYear)}
            sub="Same assumptions, at current traffic and ACV"
          />

          <div className="rounded-2xl border border-[var(--color-success-500)]/30 bg-[var(--color-success-500)]/10 p-5">
            <p className="text-sm font-semibold text-[var(--color-neutral-900)]">Measure your real capture rate</p>
            <p className="mt-1 text-sm text-[var(--color-neutral-500)]">
              Start free, capture real leads, and replace these assumptions with your own numbers.
            </p>
            <Link
              to="/signup"
              onClick={() => track('tool_cta_click', { tool_id: tool.slug, location: 'results_card' })}
              className="mt-4 inline-flex items-center gap-2 rounded-xl bg-[var(--color-accent-600)] px-6 py-3 text-sm font-semibold text-white shadow-md transition-all hover:bg-[var(--color-accent-700)]"
            >
              Start free with BurFlow
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>

          <button
            type="button"
            onClick={() => {
              track('tool_cta_click', { tool_id: tool.slug, location: 'lead_capture_button' });
              setShowLeadModal(true);
            }}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--color-neutral-200)] bg-[var(--color-neutral-0)] px-6 py-3 text-sm font-semibold text-[var(--color-neutral-700)] shadow-sm transition-all hover:border-[var(--color-accent-600)]/40 hover:text-[var(--color-accent-700)]"
          >
            <Mail className="h-4 w-4" aria-hidden="true" />
            Email me this calculation
          </button>
        </div>
      </div>
      <LeadCaptureModal
        open={showLeadModal}
        onClose={() => setShowLeadModal(false)}
        toolSlug={tool.slug}
        toolName={tool.name}
        resultType="calculation"
        resultSummary={`Illustrative estimate from your assumptions (${assumedConversionPct.toFixed(1)}% assumed lead rate, ${closeRatePct}% close rate, ${captureSharePct}% capture share): gap of ${formatNumber(results.gapLeadsPerMonth)} qualified leads/mo worth ${usd(results.gapValuePerMonth)}/mo after close rate; hypothetical recovered ${usd(results.hypotheticalRecoveredPerMonth)}/mo. Not a promised result.`}
      />
    </GenericToolWrapper>
  );
}

function useNumberState(initial: number) {
  const [value, setValue] = useState(initial);
  return [value, setValue] as const;
}

interface StatCardProps {
  icon: ReactNode;
  tone: 'error' | 'accent' | 'success';
  label: string;
  value: string;
  sub: string;
}

const toneStyles: Record<StatCardProps['tone'], string> = {
  error: 'bg-[var(--color-error-500)]/10 text-[var(--color-error-600)] border-[var(--color-error-500)]/20',
  accent: 'bg-[var(--color-accent-600)]/10 text-[var(--color-accent-700)] border-[var(--color-accent-600)]/20',
  success: 'bg-[var(--color-success-500)]/10 text-[var(--color-success-600)] border-[var(--color-success-500)]/20',
};

function StatCard({ icon, tone, label, value, sub }: StatCardProps) {
  return (
    <div className={`rounded-2xl border p-5 ${toneStyles[tone]}`}>
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide opacity-90">
        {icon}
        {label}
      </div>
      <div className="mt-2 text-2xl font-bold tabular-nums text-[var(--color-neutral-900)]">{value}</div>
      <div className="mt-1 text-xs text-[var(--color-neutral-500)]">{sub}</div>
    </div>
  );
}