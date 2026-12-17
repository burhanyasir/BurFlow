import { useState } from 'react';
import { Check, ArrowRight, ChevronDown, Quote } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PLANS, FAQS } from '../../config/landing-content';
import { parsePlanIntent, signupPathForPlan } from '../../lib/plan-intent';
import { DesignSectionHead } from '../design-system/DesignSectionHead';

export function PricingSection() {
  return (
    <section id="pricing" className="py-28">
      <div className="mx-auto max-w-6xl px-4">
        <DesignSectionHead
          eyebrow="Pricing"
          title={<>Simple pricing.<br /><em className="text-gradient-wine not-italic font-display">Serious support.</em></>}
          sub="Start free. Scale when you're ready. Every plan includes website scanning, product guidance, and conversion-focused conversations."
        />
        <div className="mt-16 grid gap-5 md:grid-cols-3">
          {PLANS.map((p) => (
            <div
              key={p.name}
              className={`relative rounded-3xl p-8 transition ${p.featured ? 'glass-strong' : 'glass'}`}
              style={p.featured ? { boxShadow: 'var(--shadow-glass), var(--shadow-wine)' } : {}}
            >
              {p.featured && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full px-3 py-1 text-[11px] font-medium text-white wine-gradient">
                  Most popular
                </div>
              )}
              <div className="text-sm text-muted-foreground">{p.name}</div>
              <div className="mt-2 flex items-baseline gap-1.5">
                <span className="font-display text-5xl tracking-tight">{p.price}</span>
                {p.period && <span className="text-sm text-muted-foreground">{p.period}</span>}
              </div>
              <p className="mt-3 text-sm text-muted-foreground">{p.description}</p>
              <Link
                to={(() => { const intent = parsePlanIntent(p.id, 'month'); return intent ? signupPathForPlan(intent) : '/signup'; })()}
                className={`mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition ${
                  p.featured ? 'btn-wine' : 'glass hover:bg-white/[0.06]'
                }`}
              >
                {p.cta} <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <div className="my-6 h-px bg-hairline" />
              <ul className="space-y-3">
                {p.features.map((f) => (
                  <li key={f} className="flex items-start gap-2.5 text-sm">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-gold" />
                    <span className="text-foreground/85">{f}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function FAQSection() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section id="faq" className="py-28">
      <div className="mx-auto max-w-4xl px-4">
        <DesignSectionHead
          eyebrow="FAQ"
          title={<>Answers, <em className="text-gradient-wine not-italic font-display">grounded.</em></>}
        />
        <div className="mt-14 space-y-3">
          {FAQS.map((f, i) => {
            const isOpen = open === i;
            return (
              <div key={f.question} className="glass overflow-hidden rounded-2xl">
                <button
                  onClick={() => setOpen(isOpen ? null : i)}
                  className="flex w-full items-center justify-between gap-6 px-6 py-5 text-left"
                >
                  <span className="text-[15px] font-medium">{f.question}</span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${isOpen ? 'rotate-180' : ''}`}
                  />
                </button>
                <div
                  className={`grid overflow-hidden transition-all duration-300 ${
                    isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                  }`}
                >
                  <div className="min-h-0">
                    <div className="px-6 pb-6 text-sm leading-relaxed text-muted-foreground">{f.answer}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function FinalCTA() {
  return (
    <section className="px-4 py-28">
      <div className="relative mx-auto max-w-5xl overflow-hidden rounded-[32px] px-6 py-20 text-center glass-strong">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10"
          style={{ background: 'radial-gradient(600px 300px at 50% 0%, oklch(0.42 0.15 15 / 0.5), transparent 70%)' }}
        />
        <Quote className="mx-auto h-6 w-6 text-gold/70" />
        <h2 className="mx-auto mt-6 max-w-3xl font-display text-4xl leading-[1.05] tracking-tight sm:text-6xl">
          Ready to turn more website visits{' '}
          <em className="text-gradient-wine not-italic">into qualified conversations?</em>
        </h2>
        <p className="mx-auto mt-5 max-w-lg text-[15px] text-muted-foreground">
          Launch a BurFlow sales agent on your site in an afternoon — with website learning,
          conversion guidance, and a human safety net built in.
        </p>
        <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link to="/signup" className="btn-wine inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-medium">
            Start Free <ArrowRight className="h-4 w-4" />
          </Link>
          <Link to="/contact" className="glass inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-medium hover:bg-white/[0.06]">
            Talk to Sales
          </Link>
        </div>
      </div>
    </section>
  );
}
