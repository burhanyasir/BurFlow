import { extractBodyText } from './extract';

export interface FaqPair {
  q: string;
  a: string;
}

export function extractTopic(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length === 0) return 'your product';
  const urlMatch = trimmed.match(/^https?:\/\/([^/]+)/i);
  if (urlMatch) {
    return urlMatch[1].replace(/^www\./, '').replace(/\.(com|io|ai|co|net|org|app|dev)$/i, '');
  }
  const words = trimmed.split(/\s+/).filter((w) => w.length > 3);
  const candidate = words.slice(0, 4).join(' ');
  return candidate.length > 0 ? candidate.toLowerCase() : trimmed.slice(0, 40).toLowerCase();
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\n+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Derives questions from real content sentences, then drafts answers from the sentence itself. */
export function generateFaqsFromText(text: string, count: number): FaqPair[] {
  const sentences = splitSentences(text);
  const candidates = sentences.filter((s) => /^(what|how|why|when|where|who|which|can|do|does|is|are|should|will|would|are there|what are)/i.test(s));
  const picked = (candidates.length >= 2 ? candidates : sentences.filter((s) => s.length > 40 && s.length < 200)).slice(0, count);
  // No usable sentences: return nothing rather than inventing
  // canned pricing/setup answers about the topic.
  if (picked.length === 0) return [];
  return picked.map((sentence) => {
    const clean = sentence.replace(/[.!?]+$/, '');
    const lower = clean.toLowerCase();
    let q: string;
    if (/^(what is|what are)/i.test(clean)) q = clean.replace(/^(what is|what are)\s+/i, (m) => m[0].toUpperCase() + m.slice(1));
    else if (/^(how|why|when|where|who|which|can|do|does|is|are|should|will|would)\b/i.test(clean)) q = clean[0].toUpperCase() + clean.slice(1);
    else q = `What is "${clean.slice(0, 60)}"?`;
    const words = lower.split(/\s+/).filter((w) => w.length > 3);
    const answer = clean.length > 120 ? `${clean.slice(0, 117).trim()}…` : clean;
    return {
      q: q.endsWith('?') ? q : `${q}?`,
      a: `Based on the source content: ${answer}${words.length > 0 ? '' : ''}`,
    };
  });
}

export function faqsToMarkdown(faqs: FaqPair[]): string {
  return faqs.map((f) => `### ${f.q}\n\n${f.a}`).join('\n\n');
}

/** Converts a fetched HTML page body into usable FAQ source text. */
export function htmlToFaqSource(html: string): string {
  return extractBodyText(html);
}