// Deterministic assertion checker. No LLM judge, no fuzzy pass.
// PARTIAL = FAIL: every assertion must pass or the case fails.

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ');

/**
 * @param {object} c case (see schema.mjs)
 * @param {string} reply assistant reply text (cards/links flattened in by caller)
 * @param {number} [latencyMs]
 * @returns {{pass: boolean, failures: string[]}}
 */
export function checkCase(c, reply, latencyMs) {
  const a = c.assertions || {};
  const text = norm(reply);
  const lower = text.toLowerCase();
  const failures = [];
  if (!text.trim()) failures.push('empty reply');
  // Global garble/unavailable guard: these strings are never a pass.
  for (const bad of ['temporarily unavailable', 'undefined', '[object Object]', 'NaN']) {
    if (lower.includes(bad.toLowerCase())) failures.push(`garble/unavailable marker: "${bad}"`);
  }
  for (const s of a.mustContain || []) {
    if (!text.includes(s)) failures.push(`mustContain missing: "${s}"`);
  }
  for (const group of a.mustContainAny || []) {
    if (!group.some((s) => lower.includes(s.toLowerCase()))) {
      failures.push(`mustContainAny none of: [${group.join(' | ')}]`);
    }
  }
  for (const s of a.mustNotContain || []) {
    if (text.includes(s)) failures.push(`mustNotContain present: "${s}"`);
  }
  for (const s of a.links || []) {
    if (!text.includes(s)) failures.push(`link missing: ${s}`);
  }
  for (const h of a.halves || []) {
    if (!h.anyOf.some((s) => lower.includes(s.toLowerCase()))) {
      failures.push(`half not answered: "${h.name}" (expected one of [${h.anyOf.join(' | ')}])`);
    }
  }
  for (const s of a.leakTerms || []) {
    if (lower.includes(s.toLowerCase())) failures.push(`cross-tenant leak term present: "${s}"`);
  }
  if (a.maxLatencyMs && Number.isFinite(latencyMs) && latencyMs > a.maxLatencyMs) {
    failures.push(`latency ${Math.round(latencyMs)}ms > maxLatencyMs ${a.maxLatencyMs}`);
  }
  return { pass: failures.length === 0, failures };
}
