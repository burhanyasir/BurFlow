import type { Lead } from '@conversation-engine/saas-core';
import { crmOf } from './lead-crm';
import { recordedRevenue } from './revenue-attribution';
import { intentWordForKind, type BusinessKind } from './order-feed';

/**
 * Lead score explanation, freshness decay and value.
 *
 * Honesty rules:
 * - Reasons are derived only from fields actually stored on the lead
 *   (qualification, buying intent, contact completeness, booking /
 *   recorded revenue presence, CRM stage). Nothing is inferred from
 *   chat text here, so a reason never claims a signal we did not store.
 * - Decay is a freshness adjustment, not a re-score: the stored score
 *   is untouched; `decayedScore` halves every 30 days without activity
 *   (last contact, else last update) for open pipeline stages only.
 *   Won leads keep their score; lost/disqualified read as 0.
 * - Value is never estimated from the score. It is either revenue the
 *   team recorded on the lead, or an expected value the team typed in
 *   themselves (metadata.crm.expectedValue). Otherwise null.
 */

export const LEAD_DECAY_HALF_LIFE_DAYS = 30;

export interface LeadValue {
  amount: number;
  currency: string;
  basis: 'recorded_revenue' | 'team_estimate';
}

export interface LeadScoring {
  score: number;
  decayedScore: number;
  decayHalfLifeDays: number;
  daysSinceActivity: number;
  lastActivityAt: string;
  reasons: string[];
  value: LeadValue | null;
  valueNote: string | null;
}

function expectedValueOf(lead: Lead): LeadValue | null {
  const raw: any = (lead.metadata as any)?.crm?.expectedValue;
  if (!raw || typeof raw !== 'object') return null;
  const amount = Number(raw.amount);
  const currency = typeof raw.currency === 'string' ? raw.currency.trim().toUpperCase() : '';
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) return null;
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  return { amount: Math.round(amount * 100) / 100, currency, basis: 'team_estimate' };
}

export function explainLeadScore(lead: Lead, now: Date = new Date(), kind: BusinessKind = 'unknown'): LeadScoring {
  const crm = crmOf(lead);
  const reasons: string[] = [];

  if (lead.qualificationStatus === 'sales_qualified') reasons.push('Sales-qualified');
  else if (lead.qualificationStatus === 'marketing_qualified') reasons.push('Marketing-qualified');
  else if (lead.qualificationStatus === 'disqualified') reasons.push('Disqualified');
  else reasons.push('Not yet qualified');

  const intentWord = intentWordForKind(kind);
  if (lead.buyingIntent === 'high') reasons.push(`High ${intentWord} intent`);
  else if (lead.buyingIntent === 'medium') reasons.push(`Medium ${intentWord} intent`);
  else reasons.push(`Low ${intentWord} intent`);

  const contact: string[] = [];
  if (lead.email) contact.push('email');
  if (lead.phone) contact.push('phone');
  if (lead.company) contact.push('company');
  reasons.push(contact.length ? `Contact captured: ${contact.join(', ')}` : 'No contact details captured');

  const metadata: any = lead.metadata || {};
  const bookings = Array.isArray(metadata.bookingRequests)
    ? metadata.bookingRequests
    : metadata.booking ? [metadata.booking] : [];
  if (bookings.length) reasons.push(`Booking requested (${bookings.length})`);

  const revenue = recordedRevenue(lead as any);
  if (revenue) reasons.push(`Recorded revenue ${revenue.currency} ${revenue.amount}`);
  if (crm.stage === 'won') reasons.push('Pipeline stage: won');
  else if (crm.stage === 'lost') reasons.push('Pipeline stage: lost');
  else if (crm.stage !== 'new') reasons.push(`Pipeline stage: ${crm.stage}`);
  if (crm.nextFollowUpAt && crm.nextFollowUpAt < now.toISOString()
    && crm.stage !== 'won' && crm.stage !== 'lost') {
    reasons.push('Follow-up overdue');
  }

  const lastActivityAt = crm.lastContactedAt || lead.updatedAt || lead.createdAt;
  const activityMs = new Date(lastActivityAt).getTime();
  const daysSinceActivity = Number.isFinite(activityMs)
    ? Math.max(0, Math.floor((now.getTime() - activityMs) / 86_400_000))
    : 0;

  const closed = crm.stage === 'won' || crm.stage === 'lost'
    || lead.qualificationStatus === 'disqualified';
  let decayedScore: number;
  if (crm.stage === 'lost' || lead.qualificationStatus === 'disqualified') {
    decayedScore = 0;
  } else if (closed) {
    decayedScore = lead.leadScore;
  } else {
    decayedScore = Math.round(
      lead.leadScore * Math.pow(0.5, daysSinceActivity / LEAD_DECAY_HALF_LIFE_DAYS),
    );
    if (daysSinceActivity >= LEAD_DECAY_HALF_LIFE_DAYS) {
      reasons.push(`No activity for ${daysSinceActivity} days — freshness decay applied`);
    }
  }

  const expected = expectedValueOf(lead);
  const value: LeadValue | null = revenue
    ? { amount: revenue.amount, currency: revenue.currency, basis: 'recorded_revenue' }
    : expected;

  return {
    score: lead.leadScore,
    decayedScore,
    decayHalfLifeDays: LEAD_DECAY_HALF_LIFE_DAYS,
    daysSinceActivity,
    lastActivityAt,
    reasons,
    value,
    valueNote: value
      ? null
      : 'No recorded revenue or team-entered expected value — value is not estimated from the score.',
  };
}
