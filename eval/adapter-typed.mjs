// Golden-eval PRODUCT adapter (2027-01-02): runs every gated
// case through the actual typed product path — the same wiring
// as engine/packages/saas-api/src/services/typed-shadow.ts
// runTypedTurn: buildCandidateSupply -> buildDeterministicTypedPlan
// -> validateTypedPlan -> executePlan -> renderExecution ->
// runGuardedTypedTurn (canonical verifier). NOT the fixture
// responder: no answer text is authored here.
//
// Difference from canary serving, deliberate: the gate judges
// the typed answer itself, so ALL rendered segment kinds are
// returned (decline/handoff/clarify included). runTypedCanaryTurn
// would hide non-servable segments behind legacy fallback and
// the gate could never see a typed decline. Serve-gating is
// tested separately (typed-canary-jan2.test.ts).
//
// Records come from fixtures/product-records.mjs (verified
// sources only). Capability: snapshot config for fixture
// tenants, capabilityConfigForVertical for the two live slugs
// (pet store / saas), mirroring chat.ts.
//
// Requires built dist: cd engine && tsc -b packages/core-types
// packages/saas-core packages/saas-api (node_modules borrowed
// per repo convention). Run:
//   cd eval && node runner.mjs --local ./adapter-typed.mjs
import { createRequire } from 'node:module';
import { RECORDS_BY_TENANT, snapshots } from './fixtures/product-records.mjs';

const require = createRequire(import.meta.url);
const core = require('../engine/packages/saas-core/dist/index.js');
const coreTypes = require('../engine/packages/core-types/dist/index.js');
const typedShadow = require(
  '../engine/packages/saas-api/dist/services/typed-shadow.js');

const NOW = '2027-01-02T00:00:00.000Z';
const LIVE_VERTICAL = {
  'burhan-s-organization-9ee3ad': ['pet', { sizingListed: true }],
  'burflow-1e3aad': ['saas', {}],
};

function capabilityFor(slug) {
  // Draft leak case slug is unverified; dentist fixture config.
  if (slug === 'demo-dentist-SLUG-UNVERIFIED') {
    return snapshots.get('fixture-demo-dentist').capability.config;
  }
  const snap = snapshots.get(slug);
  if (snap) return snap.capability.config;
  const [vertical, opts] = LIVE_VERTICAL[slug] || [];
  if (!vertical) throw new Error(`no capability config for tenant ${slug}`);
  return coreTypes.capabilityConfigForVertical(vertical, opts);
}

// Span-quote sanitising copied from typed-shadow.ts
// sanitizeExecutionSpans (not exported): a visitor span carrying
// money/a link is stripped pre-render so the verifier does not
// handoff the whole reply over the visitor's own words.
const SPAN_MONEY_OR_LINK_RE =
  /[$€£¥₹]|\b(?:AUD|USD|EUR|GBP)\s?\d|https?:\/\/|www\./i;
function sanitizeExecutionSpans(output) {
  return {
    ...output,
    results: output.results.map((r) =>
      'spanText' in r && r.spanText && SPAN_MONEY_OR_LINK_RE.test(r.spanText)
        ? { ...r, spanText: null }
        : r),
  };
}

export default async function respond(evalCase) {
  const slug = evalCase.tenant.slug;
  const records = RECORDS_BY_TENANT[slug];
  if (!records) throw new Error(`no product records for tenant ${slug}`);
  const capability = capabilityFor(slug);
  const message = evalCase.input.text;

  const supply = core.buildCandidateSupply({
    tenantId: slug, records, capability, now: NOW,
  });
  const suppliedIds = new Set(supply.candidateIds);
  const supplied = records.filter((r) => suppliedIds.has(r.id));

  let captured = { validation: null, execution: null, rendered: null };
  const guarded = await core.runGuardedTypedTurn({
    planner: () => typedShadow.buildDeterministicTypedPlan({
      message, records: supplied,
    }),
    plannerTimeoutMs: 1500,
    now: NOW,
    validate: (raw) => {
      captured.validation = core.validateTypedPlan(raw, {
        message, candidates: supply.candidates, capability,
      });
      return captured.validation;
    },
    execute: (plan) => {
      captured.execution = core.executePlan(plan, records, {
        tenantId: slug, now: NOW,
        capabilities: {
          productQuote: capability.tools.productQuote
            || capability.tools.menu
            || capability.recordKinds.includes('service'),
          planPricing: capability.tools.planPricing,
          policy: capability.recordKinds.includes('policy'),
        },
      });
      return captured.execution;
    },
    render: (exec, plan) => {
      captured.rendered = core.renderExecution(
        sanitizeExecutionSpans(exec), {
          language: plan.language,
          capabilityResponses:
            captured.validation?.status !== 'invalid'
              ? captured.validation?.capabilityResponses : [],
        });
      return captured.rendered.segments;
    },
  });

  // guarded.text is the canonical verifier text (handoff text
  // when verification fails whole). Cards ride along as the
  // widget would show them.
  const cards = (captured.rendered?.cards || []).map((card) => ({
    title: card.title,
    ...(card.priceText ? { price: card.priceText } : {}),
    ...(card.buyUrl ? { url: card.buyUrl } : {}),
  }));
  return { responseText: guarded.text, cards };
}
