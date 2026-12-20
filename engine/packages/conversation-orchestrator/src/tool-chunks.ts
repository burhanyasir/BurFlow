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
  return TOOL_BODY_RE.test(content || '');
}

/**
 * Drop tool-page chunks from assembled knowledge text
 * ("[Label] content" blocks joined by blank lines, the format both
 * ranked retrieval and the dump produce). Lines belong to the most
 * recent label; unlabelled knowledge keeps only lines without strong
 * tool markers. No-op when the visitor asked about a tool.
 */
export function filterToolPageKnowledge(knowledge: string, message: string): string {
  const kb = knowledge || '';
  if (!kb || queryAsksAboutTool(message)) return kb;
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
  return kept.join('\n');
}
