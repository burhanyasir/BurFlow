/**
 * Free-tool page chunks (FAQ generators, ROI calculators, converters)
 * are marketing utilities, not the tenant's product knowledge. When a
 * site crawl indexes them beside the real offer, retrieval keeps
 * surfacing them for unrelated questions — live on the BurFlow
 * homepage tenant: a Shopify catalog-sync question was answered with
 * FAQ-generator text, an analytics question with the leaked-revenue
 * calculator chunk, a two-websites question with "Up to 3 URLs. The
 * generator combines them…", and a human-takeover/support-hours
 * question with ROI-calculator copy. The shared words (automatically,
 * conversion, website, support) outrank the real chunks.
 *
 * Rule: tool-page chunks are excluded from retrieval, the knowledge
 * dump's front ranks, and extractive answering — unless the visitor
 * is actually asking about that tool.
 */

/** Visitor is asking about a free tool itself — tool chunks may answer. */
export function queryAsksAboutTool(message: string): boolean {
  return /\b(faq generator|generate faqs?|roi calculator|calculate (the )?roi|leaked revenue|free tools?|online tools?|generator tool|calculator tool|prompt generator|ai prompts?)\b/i
    .test(message || '')
    || /\b(generator|calculator|converter)\b/i.test(message || '');
}

const TOOL_LABEL_RE =
  /\/tools\/|\b(faq generator|roi calculator|leaked revenue|website faq|pdf to faq|docx to faq|html to faq|notion to faq|google docs to faq|webpage to faq|chatbot roi|free tool|online tool|prompt generator|ai prompt)\b/i;

/** Strong in-body markers of a free-tool page, whatever its title. */
const TOOL_BODY_RE =
  /\/tools\/[a-z0-9-]+|\b(faq generator|roi calculator|leaked revenue is|generator crawls|generator combines|generated in your browser|instant demo conversion|prompt generator|create high-quality ai prompts|proven frameworks like ape)\b/i;

/**
 * Is this chunk a free-tool page? `label` is the chunk title and/or
 * source URL; a title that is itself a generator/calculator/converter
 * page counts even when the body markers were sliced away.
 */
export function isToolPageChunk(label: string, content: string): boolean {
  const head = label || '';
  if (TOOL_LABEL_RE.test(head)) return true;
  if (/\b(generator|calculator|converter)\b/i.test(head)
    && /\b(free|generate|calculate|convert|upload|paste|no sign-?up|try it|instant)\b/i.test(content || '')) {
    return true;
  }
  // MenuChip1953 live: "[AI Reply Generator | BurFlow] Product:
  // AI Reply Generator BurFlow / Price: USD 0" — the label line's
  // own body carries no free/generate marker (it sits in the next
  // lines), so the chunk survived and its USD 0 card trailed the
  // plan-pricing answer. An AI/free/online generator/calculator/
  // converter title is a tool page by its own typed shape; a real
  // product ("Diesel Generator") carries no such qualifier.
  if (/\b(generator|calculator|converter)\b/i.test(head)
    && /\b(ai|free|online|tool)\b/i.test(head)) {
    return true;
  }
  return TOOL_BODY_RE.test(content || '');
}

/**
 * Drop tool-page chunks from assembled knowledge text
 * ("[Label] content" blocks joined by blank lines, the format both
 * ranked retrieval and the dump produce). Lines belong to the most
 * recent label; unlabelled knowledge keeps only lines without strong
 * tool markers. No-op when the visitor asked about a tool.
 */
/**
 * Memoised filtered corpus (latency 2026-12-24 18:32, Team 3).
 * Measured on a 37,357-char corpus over 60 warm deterministic
 * turns (6 typed-style messages, mock KB provider, LLM keys
 * unset): this filter ran 7.50x/turn (268,675 receiver chars/turn
 * in split('\n') alone; 0.683ms/call micro-bench, ~5.1ms/turn)
 * because ~29 completer/grounding call sites each re-filtered the
 * identical corpus before their relevance gates, re-splitting,
 * re-running the per-line regexes and re-joining a fresh ~corpus-
 * sized string every time. The filtered result is a pure function
 * of the exact knowledge content (the message only decides the
 * asks-about-a-tool no-op above), so it is memoised on exact
 * content in a bounded LRU, same isolation argument as the
 * kbDerived cache in advanced-sales: a hit requires byte-identical
 * knowledge, so a rescanned/edited KB rebuilds (never stale) and
 * one tenant can never receive another's filtered text. Returning
 * the same string reference also makes downstream memoised
 * split/sentence lookups identity-fast instead of value-compare.
 * Strings are immutable, so no copy-on-return is needed. Small
 * knowledge builds directly (already cheap). Entry-array compared
 * with ===, NOT a concatenated Map key (that would copy the whole
 * corpus per call).
 */
const filteredKbCache: { kb: string; filtered: string }[] = [];
const FILTERED_KB_CACHE_MAX = 16;
const FILTERED_KB_CACHE_MIN_CHARS = 1000;

export function filterToolPageKnowledge(knowledge: string, message: string): string {
  const kb = knowledge || '';
  if (!kb || queryAsksAboutTool(message)) return kb;
  if (kb.length >= FILTERED_KB_CACHE_MIN_CHARS) {
    const idx = filteredKbCache.findIndex((e) => e.kb === kb);
    if (idx >= 0) {
      const [hit] = filteredKbCache.splice(idx, 1);
      filteredKbCache.push(hit);
      return hit.filtered;
    }
  }
  const kept: string[] = [];
  let inToolChunk = false;
  for (const line of kb.split('\n')) {
    // Industries demo mock ("SaaS demo: Business includes 25 seats;
    // additional seats bill monthly at $12 each") is illustrative
    // copy, never a plan record — it leaked into the seats answer
    // as "Business: 25 team members" (2026-12-18 audit).
    if (/\bdemo\b[^.\n]{0,80}\b(seats?|team members?)\b/i.test(line)
      && /\b(additional|extra)\s+seats?\b|\$\s?\d+\s*(each|per seat)/i.test(line)) continue;
    const labelMatch = line.match(/^\[([^\]]{1,200})\]\s*(.*)$/);
    if (labelMatch) {
      inToolChunk = isToolPageChunk(labelMatch[1], labelMatch[2]);
      if (inToolChunk) continue;
      kept.push(line);
      continue;
    }
    if (inToolChunk) continue;
    // A tool sentence that lost its label (budget slice, merged
    // chunk) still must not answer an unrelated question.
    if (TOOL_BODY_RE.test(line)) continue;
    kept.push(line);
  }
  const filtered = kept.join('\n');
  if (kb.length >= FILTERED_KB_CACHE_MIN_CHARS) {
    filteredKbCache.push({ kb, filtered });
    while (filteredKbCache.length > FILTERED_KB_CACHE_MAX) filteredKbCache.shift();
  }
  return filtered;
}
