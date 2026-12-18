import { useEffect, useState } from 'react';
import { apiClient } from './api-client';

/**
 * What kind of business this workspace is, for dashboard gating.
 * Booking cards/nav only make sense for appointment businesses
 * (clinic, salon, restaurant, consultant, SaaS demo). A store
 * (ecommerce / pet / retail / beauty products / home goods) must
 * never see booking signals — it sees customers, product questions
 * and email sign-ups instead. Unknown type = show the neutral set
 * (no booking) until the type is known, never guess booking on.
 */
export type BusinessKind = 'store' | 'booking' | 'saas' | 'unknown';

const STORE = /ecommerce|e-commerce|pet|retail|store|shop|beauty|home|fashion|grocery|product/;
const BOOKING = /clinic|dent|salon|spa|restaurant|cafe|consult|service|education|school|real.?estate|fitness|gym|law|hotel|travel|repair|home.?service/;
const SAAS = /saas|software|agency|platform/;

export function classifyBusinessType(raw?: string | null): BusinessKind {
  if (!raw) return 'unknown';
  const t = raw.toLowerCase().trim();
  if (!t) return 'unknown';
  if (SAAS.test(t)) return 'saas';
  if (STORE.test(t)) return 'store';
  if (BOOKING.test(t)) return 'booking';
  return 'unknown';
}

export function showsBooking(kind: BusinessKind): boolean {
  return kind === 'booking' || kind === 'saas';
}

/** Plain owner words for the customers page, per kind. */
export function customersLabel(kind: BusinessKind): string {
  if (kind === 'store') return 'Customers & sign-ups';
  if (kind === 'saas') return 'Leads & demo requests';
  if (kind === 'booking') return 'Leads & bookings';
  return 'Customers';
}

let cached: { kind: BusinessKind; raw?: string } | null = null;

export function useBusinessKind(): { kind: BusinessKind; raw?: string; loading: boolean } {
  const [state, setState] = useState<{ kind: BusinessKind; raw?: string; loading: boolean }>(
    cached ? { ...cached, loading: false } : { kind: 'unknown', loading: true },
  );
  useEffect(() => {
    if (cached) return;
    let alive = true;
    apiClient
      .get<{ progress?: { businessType?: string } }>('/onboarding/progress')
      .then((res) => {
        const raw = res?.progress?.businessType;
        cached = { kind: classifyBusinessType(raw), raw };
        if (alive) setState({ ...cached, loading: false });
      })
      .catch(() => {
        if (alive) setState({ kind: 'unknown', loading: false });
      });
    return () => { alive = false; };
  }, []);
  return state;
}
