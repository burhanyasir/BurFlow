import { useEffect, useState } from 'react';
import { apiClient } from './api-client';
import { classifyBusinessType, type BusinessKind } from './business-kind-core';

export {
  classifyBusinessType,
  showsBooking,
  shouldShowBookingRow,
  funnelPercent,
  customersLabel,
  INDUSTRY_KIND,
  type BusinessKind,
} from './business-kind-core';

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
