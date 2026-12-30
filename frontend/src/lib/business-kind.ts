import { useEffect, useState } from 'react';
import { apiClient } from './api-client';
import { storage } from './storage';
import {
  classifyBusinessType,
  createBusinessKindCache,
  type BusinessKind,
} from './business-kind-core';

export {
  classifyBusinessType,
  showsBooking,
  shouldShowBookingRow,
  shouldShowStoreRows,
  shouldShowBoughtRow,
  readyToActLabel,
  customerStageLabel,
  customerStageShortLabel,
  funnelPercent,
  customersLabel,
  roiValueLabel,
  roiExpectedLabel,
  roiCloseRateLabel,
  recordedRevenueLabel,
  recordedDealNoun,
  recordDealActionLabel,
  idealAudienceLabel,
  bookingRequestsLabel,
  bookingRequestLabel,
  intentLabel,
  peopleNoun,
  personNoun,
  waitingPeopleLabel,
  waitingPeopleBadgeText,
  inboxTruncatedOlderPhrase,
  onboardingNextStepPhrase,
  onboardingSteerPhrase,
  firstChatQuestionPhrase,
  firstChatFallbackSuggestions,
  knowledgeQuestionsPhrase,
  dataSourceRecordsPhrase,
  dataSourceAllowlistPlaceholder,
  dataSourceQuotedHint,
  shouldShowPartyColumn,
  shouldShowBoughtNote,
  INDUSTRY_KIND,
  VERTICAL_KIND,
  kindForVertical,
  type BusinessKind,
  type CanonicalVertical,
} from './business-kind-core';

// Scoped to the active workspace and invalidated on every identity
// change (see auth-context). An unscoped module cache leaked the
// previous workspace's kind into nav/cards/funnel after a switch
// or logout→login in the same SPA session until a hard reload.
const cache = createBusinessKindCache();

export function invalidateBusinessKindCache(): void {
  cache.invalidate();
}

/**
 * The workspace the API calls will hit: the token's tenantId claim
 * decides that, so it decides the cache scope too. Falls back to
 * the stored session tenant, then null (signed out / unknown).
 */
function currentScope(): string | null {
  try {
    const token = storage.getToken();
    const payload = token?.split('.')[1];
    if (payload) {
      const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
      if (typeof json.tenantId === 'string' && json.tenantId) return json.tenantId;
    }
    const tenant = storage.getAuthSession()?.tenant as { id?: unknown } | undefined;
    return typeof tenant?.id === 'string' && tenant.id ? tenant.id : null;
  } catch {
    return null;
  }
}

interface KindState {
  kind: BusinessKind;
  raw?: string;
  loading: boolean;
}

export function useBusinessKind(): KindState {
  const [state, setState] = useState<KindState>(() => {
    const hit = cache.get(currentScope());
    return hit ? { ...hit, loading: false } : { kind: 'unknown', loading: true };
  });

  useEffect(() => {
    let alive = true;
    const load = () => {
      const scope = currentScope();
      const hit = cache.get(scope);
      if (hit) {
        if (alive) setState({ ...hit, loading: false });
        return;
      }
      const generation = cache.generation();
      if (alive) setState({ kind: 'unknown', loading: true });
      apiClient
        .get<{ progress?: { businessType?: string } }>('/onboarding/progress')
        .then((res) => {
          // Superseded by a switch/logout/login while in flight:
          // this result belongs to the old workspace, drop it.
          if (cache.generation() !== generation || currentScope() !== scope) return;
          const raw = res?.progress?.businessType;
          const value = { kind: classifyBusinessType(raw), raw };
          cache.set(scope, value);
          if (alive) setState({ ...value, loading: false });
        })
        .catch(() => {
          if (cache.generation() !== generation) return;
          if (alive) setState({ kind: 'unknown', loading: false });
        });
    };
    load();
    const unsubscribe = cache.subscribe(load);
    return () => { alive = false; unsubscribe(); };
  }, []);

  return state;
}
