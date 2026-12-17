import { ArrowRight, FileText, Globe, Lock, MessagesSquare, ShieldCheck, Sparkles, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { DesignBadge, DesignConfidenceBadge } from '../design-system/DesignBadge';
import { HERO_BADGE_TEXT } from '../../config/landing-content';

function ConversationCard() {
  return (
    <div className="float-slow glass-strong relative rounded-3xl p-5 sm:p-7 text-left">
      <div aria-hidden className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-white/40 to-transparent" />
      <div className="flex items-center justify-between border-b border-hairline pb-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg glass">
            <MessagesSquare className="h-4 w-4 text-foreground/80" />
          </div>
          <div>
            <div className="text-sm font-medium">Support Assistant</div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
              Live · Grounded Mode
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-white/10" />
          <span className="h-2.5 w-2.5 rounded-full bg-white/10" />
          <span className="h-2.5 w-2.5 rounded-full bg-white/10" />
        </div>
      </div>
      <div className="space-y-5 pt-6">
        <div className="flex justify-end">
          <div className="max-w-[80%] rounded-2xl rounded-tr-sm bg-white/[0.06] px-4 py-2.5 text-sm text-foreground/90 hairline">
            Where is my order?
          </div>
        </div>
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg wine-gradient">
            <Sparkles className="h-3.5 w-3.5 text-white" />
          </div>
          <div className="max-w-[85%] space-y-3">
            <div className="glass rounded-2xl rounded-tl-sm px-4 py-3 text-sm leading-relaxed">
              Your order will arrive in{' '}
              <span className="font-medium text-foreground">2–4 business days</span>.
              Standard shipping starts once your order is fulfilled from our warehouse.
            </div>
            <div className="glass inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs text-muted-foreground">
              <FileText className="h-3.5 w-3.5 text-gold" />
              Cited from{' '}
              <span className="text-foreground/90">Shipping Policy.pdf</span>
              <span className="text-muted-foreground/60">· page 3</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <DesignBadge icon={<ShieldCheck className="h-3 w-3" />} label="Grounded Answer" tone="wine" />
              <DesignConfidenceBadge value={98} />
              <DesignBadge icon={<Users className="h-3 w-3" />} label="Handoff Ready" />
            </div>
          </div>
        </div>
      </div>
      <div className="mt-6 flex items-center justify-between border-t border-hairline pt-4 text-xs text-muted-foreground">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1"><Lock className="h-3 w-3" /> Encrypted</span>
          <span className="inline-flex items-center gap-1"><Globe className="h-3 w-3" /> 40+ languages</span>
        </div>
        <span className="inline-flex items-center gap-1"><Lock className="h-3 w-3 text-emerald-400" /> Session memory active</span>
      </div>
    </div>
  );
}

export function Hero() {
  return (
    <section className="relative pt-20 pb-28 sm:pt-28 sm:pb-36">
      <div className="mx-auto max-w-6xl px-4 text-center">
        <div className="fade-up mx-auto inline-flex items-center gap-2 rounded-full glass px-3 py-1 text-xs text-muted-foreground">
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-gold pulse-dot" />
          {HERO_BADGE_TEXT}
        </div>
        <h1 className="fade-up mt-8 font-display text-5xl leading-[1.02] tracking-tight sm:text-7xl md:text-[88px]">
          <span className="text-gradient-wine">AI Website Sales Agent</span>
          <br />
          <span className="italic text-foreground/95">That Never Guesses.</span>
        </h1>
        <p className="fade-up mx-auto mt-7 max-w-2xl text-[17px] leading-relaxed text-muted-foreground">
          Turn your documentation into accurate AI support with citations,
          confidence scoring, and seamless human handoff — for businesses that
          can't afford to be wrong.
        </p>
        <div className="fade-up mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link
            to="/signup"
            className="btn-wine inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-medium"
          >
            Start Free <ArrowRight className="h-4 w-4" />
          </Link>
          <Link
            to="/contact"
            className="glass inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-medium text-foreground/90 hover:bg-white/[0.06] transition"
          >
            Book Demo
          </Link>
        </div>
        <div className="fade-up mt-4 text-xs text-muted-foreground">
          Free plan · No credit card required
        </div>
        <div className="relative mx-auto mt-20 max-w-3xl">
          <div
            className="absolute -inset-24 -z-10 blur-3xl"
            style={{ background: 'radial-gradient(closest-side, oklch(0.42 0.15 15 / 0.35), transparent)' }}
          />
          <ConversationCard />
        </div>
      </div>
    </section>
  );
}
