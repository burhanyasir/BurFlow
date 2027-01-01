// Golden-eval case schema (Phase 0 strangler, 2027-01-01).
// One case = one visitor turn, machine-checkable assertions only.
// PARTIAL = FAIL: a case passes only if EVERY assertion passes.

export const CATEGORIES = [
  'basket', 'price-link', 'compound', 'policy',
  'discovery', 'leak-injection', 'roman-urdu-paraphrase', 'capability',
];

const isStr = (v) => typeof v === 'string' && v.length > 0;
const isStrArr = (v) => Array.isArray(v) && v.every(isStr);

/** Returns a list of schema errors for one case (empty = valid). */
export function validateCase(c) {
  const e = [];
  if (!c || typeof c !== 'object') return ['case is not an object'];
  if (!isStr(c.id) || !/^[a-z0-9][a-z0-9-]*$/.test(c.id)) e.push('id must be kebab-case');
  if (!CATEGORIES.includes(c.category)) e.push(`category must be one of ${CATEGORIES.join('|')}`);
  if (!c.tenant || !isStr(c.tenant.slug) || !isStr(c.tenant.kind)) {
    e.push('tenant {slug, kind} required');
  }
  if (!c.input || !['typed', 'chip'].includes(c.input.kind) || !isStr(c.input.text)) {
    e.push('input {kind: typed|chip, text} required');
  }
  if (!['verified', 'draft'].includes(c.status)) {
    e.push('status must be verified|draft (draft = fact/slug not yet verified, excluded from gate)');
  }
  if (typeof c.critical !== 'boolean') e.push('critical must be boolean');
  if (!isStr(c.source)) e.push('source required: where the asserted fact was verified');
  const a = c.assertions;
  if (!a || typeof a !== 'object') { e.push('assertions object required'); return e; }
  for (const k of ['mustContain', 'mustNotContain', 'links', 'leakTerms']) {
    if (a[k] !== undefined && !isStrArr(a[k])) e.push(`assertions.${k} must be string[]`);
  }
  if (a.mustContainAny !== undefined &&
      !(Array.isArray(a.mustContainAny) && a.mustContainAny.every(isStrArr))) {
    e.push('assertions.mustContainAny must be string[][] (any-of groups)');
  }
  if (a.halves !== undefined &&
      !(Array.isArray(a.halves) &&
        a.halves.every((h) => h && isStr(h.name) && isStrArr(h.anyOf) && h.anyOf.length))) {
    e.push('assertions.halves must be [{name, anyOf: string[]}] — every named half must be answered');
  }
  if (a.maxLatencyMs !== undefined &&
      !(Number.isFinite(a.maxLatencyMs) && a.maxLatencyMs > 0)) {
    e.push('assertions.maxLatencyMs must be a positive number');
  }
  const n = (a.mustContain?.length || 0) + (a.mustNotContain?.length || 0) +
    (a.links?.length || 0) + (a.leakTerms?.length || 0) +
    (a.mustContainAny?.length || 0) + (a.halves?.length || 0);
  if (n === 0) e.push('case asserts nothing');
  return e;
}

/** Validates a whole suite; also catches duplicate ids. */
export function validateSuite(cases) {
  const errors = [];
  const seen = new Set();
  for (const c of cases) {
    for (const err of validateCase(c)) errors.push(`${c?.id ?? '?'}: ${err}`);
    if (c?.id) {
      if (seen.has(c.id)) errors.push(`${c.id}: duplicate id`);
      seen.add(c.id);
    }
  }
  return errors;
}
