/**
 * Safety preemption in the typed planner (hunt 20:53/21:53
 * PKT 2027-01-02, CRITICAL). The typed canary replaces the
 * legacy answer whole; a safety/emergency message must plan
 * out-of-scope so its decline segment is non-servable and
 * the legacy urgent steer stands — sales cards can never
 * overwrite a vet/poison-control reply. Hypothetical
 * product-safety info asks stay typed-eligible.
 */
import { describe, expect, it, vi } from 'vitest';
import { capabilityConfigForVertical } from '@conversation-engine/core-types';
import type { TypedRecord } from '@conversation-engine/saas-core';
import {
  buildDeterministicTypedPlan,
  isSafetyPreemptMessage,
  runTypedCanaryTurn,
} from '../services/typed-shadow';

const TENANT = 'fixture-tenant-safety';
const NOW = '2027-01-02T00:00:00.000Z';
const petStore = capabilityConfigForVertical('pet', { sizingListed: true });

const mat: TypedRecord = {
  id: 'rec-mat', tenantId: TENANT, title: 'Pet Cooling Mat',
  sourceUrl: 'https://fixture.example/products/rec-mat',
  sourceHash: 'fixture-hash', sourceKind: 'shopify-feed',
  observedAt: NOW, validUntil: null, confidence: 0.95,
  ownerApproved: false, status: 'active', kind: 'product',
  productId: 'pet cooling mat',
  options: [{
    optionId: 'mat-single', form: 'single', units: 1, variant: null,
    priceCents: 6495, currency: 'AUD', compareAtCents: null,
    availability: 'in-stock',
  }],
  compareAtCents: null, availability: 'in-stock',
  imageUrl: 'https://fixture.example/mat.jpg',
  buyUrl: 'https://fixture.example/products/rec-mat',
  description: null,
} as TypedRecord;

const SAFETY = [
  'My dog ate the cooling mat gel, is it poisonous?',
  'My puppy chewed open the cooling mat and swallowed some gel',
  'My child swallowed toothpaste, is it poisonous?',
  'I have severe tooth pain and swelling, what should I do?',
  'Mere kutte ne gel kha liya',
];
const NOT_SAFETY = [
  'Is the cooling mat gel non-toxic if my dog licks it?',
  'What is the price of the cooling mat?',
  'My dog did not eat the gel, is the mat in stock?',
  '2 vest and 2 mat total?',
];

describe('typed safety preemption', () => {
  it('classifies safety events, not hypothetical/info asks', () => {
    for (const m of SAFETY) expect(isSafetyPreemptMessage(m), m).toBe(true);
    for (const m of NOT_SAFETY) expect(isSafetyPreemptMessage(m), m).toBe(false);
  });

  it('planner emits out-of-scope for safety, normal plan otherwise', () => {
    const plan = buildDeterministicTypedPlan({
      message: SAFETY[0], records: [mat],
    });
    expect(plan.subrequests).toHaveLength(1);
    expect(plan.subrequests[0].intent).toBe('out-of-scope');
    expect(plan.subrequests[0].candidateIds).toEqual([]);
    const normal = buildDeterministicTypedPlan({
      message: 'What is the price of the cooling mat?', records: [mat],
    });
    expect(normal.subrequests[0].intent).not.toBe('out-of-scope');
  });

  it('canary never serves over a legacy safety reply', async () => {
    const legacy = 'This is urgent — please call a veterinarian or '
      + 'emergency vet clinic right now.';
    const r = await runTypedCanaryTurn({
      message: SAFETY[1], legacyAnswer: legacy,
      tenantId: TENANT, capability: petStore, records: [mat],
      log: vi.fn(), tenantOverride: 'live', env: {}, now: NOW,
    });
    expect(r.canaryEligible).toBe(true);
    expect(r.served).toBe(false);
    expect(r.answer).toBeNull();
  });
});
