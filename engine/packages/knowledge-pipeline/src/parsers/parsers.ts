import { ParsedDocument, SourceType } from '../types';
import { DocumentParser, WebCrawler } from '../interfaces';
import { createHash, randomUUID } from 'crypto';
import {
  resolvePublicUrl as resolvePublicUrlGuard,
  fetchPublicUrl,
  isAllowedUrlPort,
  isAllowedRedirectTarget,
  isPrivateHostname,
  isPrivateIpAddress,
  type DnsLookupAll,
  type ResolvedPublicUrl,
} from './ssrf';


// ─── Linear HTML scanning (security5 ReDoS) ───────────────────────
// The parsers used lazy-span regexes (`<script[^>]*>[\s\S]*?</script>`,
// `<ul[^>]*>([\s\S]*?)</ul>`, `<[^>]+>`, PDF `[\s\S]*?] TJ`): with
// many unclosed opening tags each attempt rescans to end-of-input, so
// a 640KB unclosed-<script> upload took 22s in ONE regex and a 5MB
// upload (the inline cap) blocked the shared event loop for minutes.
// These scanners walk the input once: a close-tag search that fails
// proves no close exists later either (dead set), so total work is
// linear in input size. Semantics mirror the regexes: first close
// tag wins, an unclosed block tag drops only the tag itself.

interface ScannedTag {
  name: string;
  attrs: string;
  closing: boolean;
  selfClosing: boolean;
  /** Index just past the opening tag's '>'. */
  contentStart: number;
}

/** Parse the tag starting at html[lt] === '<'. Null when no '>'
 *  remains (rest is text) or it is not a tag at all. */
function parseTagAt(html: string, lt: number): { tag: ScannedTag; end: number } | null {
  const gt = html.indexOf('>', lt + 1);
  if (gt === -1) return null;
  const inner = html.slice(lt + 1, gt);
  const m = inner.match(/^\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9:-]*)/);
  if (!m) return { tag: { name: '', attrs: inner, closing: false, selfClosing: false, contentStart: gt + 1 }, end: gt + 1 };
  return {
    tag: {
      name: m[2].toLowerCase(),
      attrs: inner.slice(m[0].length),
      closing: m[1] === '/',
      selfClosing: /\/\s*$/.test(inner),
      contentStart: gt + 1,
    },
    end: gt + 1,
  };
}

interface TagBlock { name: string; attrs: string; inner: string }

/** Every `<name ...>inner</name>` block for the given names, in
 *  document order, first close tag wins (lazy-regex semantics). */
function scanTagBlocks(html: string, names: ReadonlySet<string>, limit = Infinity): TagBlock[] {
  const blocks: TagBlock[] = [];
  const lower = html.toLowerCase();
  const dead = new Set<string>();
  let i = 0;
  while (i < html.length && blocks.length < limit) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    const parsed = parseTagAt(html, lt);
    if (!parsed) break;
    const { tag, end } = parsed;
    if (!tag.closing && !tag.selfClosing && names.has(tag.name) && !dead.has(tag.name)) {
      const closeIdx = lower.indexOf(`</${tag.name}`, end);
      if (closeIdx === -1) {
        dead.add(tag.name);
        i = end;
        continue;
      }
      const closeGt = html.indexOf('>', closeIdx);
      blocks.push({ name: tag.name, attrs: tag.attrs, inner: html.slice(end, closeIdx) });
      i = closeGt === -1 ? html.length : closeGt + 1;
      continue;
    }
    i = end;
  }
  return blocks;
}

/** Opening tags with the given name, in document order. */
function scanOpeningTags(html: string, name: string): ScannedTag[] {
  const tags: ScannedTag[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    const parsed = parseTagAt(html, lt);
    if (!parsed) break;
    if (!parsed.tag.closing && parsed.tag.name === name) tags.push(parsed.tag);
    i = parsed.end;
  }
  return tags;
}

/**
 * Ops 1553: an href attribute value in any valid HTML spelling —
 * quoted, single-quoted, unquoted (minifiers emit <a href=/x> by
 * default) or spaced around '='. Quoted-only matching never queued
 * a minified site's links. The lookbehind keeps data-href out.
 * Unquoted values end at whitespace or >; '=' stays (query strings).
 */
function hrefAttrValue(attrs: string): string | null {
  const m = attrs.match(/(?<![-\w])href\s*=\s*(?:["']([^"']+)["']|([^\s"'<>`]+))/i);
  return m ? (m[1] ?? m[2]) : null;
}

/**
 * Ops 1453: the document base URL (mirror of saas-core scanner).
 * Browsers resolve relative URLs against the first <base href>, so
 * ignoring it queued page-relative paths (404) for links a visitor
 * reaches fine and the live child never entered knowledge. Only a
 * same-site base is honoured (identical host or www/apex pair, same
 * port, no https->http downgrade); a foreign base is ignored and
 * links resolve against the page, so a base can never pull relative
 * links off the crawled site.
 */
function documentBaseUrl(html: string, pageBase: string): string {
  for (const tag of scanOpeningTags(html, 'base')) {
    const m = tag.attrs.match(/\bhref\s*=\s*["']([^"']*)["']/i)
      ?? tag.attrs.match(/\bhref\s*=\s*([^\s>]+)/i);
    if (!m) continue;
    try {
      const page = new URL(pageBase);
      const resolved = new URL(m[1].trim().replace(/&amp;/gi, '&'), page);
      resolved.hash = '';
      resolved.username = '';
      resolved.password = '';
      const hostKey = (h: string) => h.toLowerCase().replace(/^www\./, '');
      const sameSite = (resolved.protocol === 'http:' || resolved.protocol === 'https:')
        && !(page.protocol === 'https:' && resolved.protocol !== 'https:')
        && resolved.port === page.port
        && hostKey(resolved.hostname) === hostKey(page.hostname);
      if (sameSite && resolved.toString().length <= CRAWLER_MAX_URL_CHARS) {
        return resolved.toString();
      }
    } catch { /* malformed base: resolve against the page */ }
    return pageBase;
  }
  return pageBase;
}

/** Drop every tag, keep the text (linear `<[^>]+>` replacement). */
function stripTags(html: string, replacement = ''): string {
  const parts: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { parts.push(html.slice(i)); break; }
    parts.push(html.slice(i, lt));
    const parsed = parseTagAt(html, lt);
    if (!parsed) { parts.push(html.slice(lt)); break; }
    parts.push(replacement);
    i = parsed.end;
  }
  return parts.join('');
}

const REMOVE_BLOCK_TAGS = new Set([
  'script', 'style', 'svg', 'noscript', 'iframe', 'form',
  'nav', 'footer', 'header', 'aside',
]);
const NEWLINE_TAGS = new Set([
  'br', 'hr', 'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'li', 'tr', 'blockquote',
]);

/** Visible text: boilerplate blocks removed, block tags become
 *  newlines, other tags spaces, entities decoded. Linear. */
function stripHtmlLinear(html: string): string {
  const lower = html.toLowerCase();
  const dead = new Set<string>();
  const parts: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { parts.push(html.slice(i)); break; }
    parts.push(html.slice(i, lt));
    const parsed = parseTagAt(html, lt);
    if (!parsed) { parts.push(html.slice(lt)); break; }
    const { tag, end } = parsed;
    if (!tag.closing && !tag.selfClosing && REMOVE_BLOCK_TAGS.has(tag.name) && !dead.has(tag.name)) {
      const closeIdx = lower.indexOf(`</${tag.name}`, end);
      if (closeIdx === -1) {
        // Unclosed boilerplate tag: drop only the tag, keep the
        // following text (old regex semantics), and never search
        // for this close tag again.
        dead.add(tag.name);
        i = end;
        continue;
      }
      const closeGt = html.indexOf('>', closeIdx);
      i = closeGt === -1 ? html.length : closeGt + 1;
      continue;
    }
    parts.push(NEWLINE_TAGS.has(tag.name) ? '\n' : ' ');
    i = end;
  }
  // Sale announcement bars live inside <header> (Shopify utility
  // bar), which boilerplate removal drops — the tenant's sale end
  // date then never reaches the KB and the widget honestly says
  // "not listed" beside a banner the visitor can see (live
  // 2026-12-26, rescan 50/108, banner 31 Dec AEDT). Preserve the
  // sale-end sentence from removed blocks as a typed record,
  // generic for any tenant; nav/footer text itself stays dropped.
  const saleRecords: string[] = [];
  for (const block of scanTagBlocks(html, new Set(['header', 'nav', 'footer', 'aside']))) {
    const text = stripTags(block.inner, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ').trim();
    const m = text.match(/[^.!?\n]{0,60}?\b(?:sale|current period) ends?\b[^.!?\n]{0,90}/i);
    if (m && /\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2}\b|\b\d{4}-\d{2}-\d{2}\b/i.test(m[0])) {
      let sentence = m[0].replace(/^[^A-Za-z]+/, '')
        .replace(/(\b(?:AEDT|AEST|ACDT|ACST|AWST|UTC|GMT|EST|EDT|PST|PDT)\b).*$/i, '$1')
        .replace(/\s+\b(?:Home|Shop|About|Contact|Search|Account|Cart|Menu)\b.*$/, '')
        .trim();
      // Weekly auto-extend clause can sit after the timezone the
      // truncation above cuts at — preserve the published opt-in
      // (canonical clause) or the roll is silently lost on rescan.
      const weeklyClause = /\b(?:auto[- ]?extends?|extended|extends|renewed|rolls? over)\b[^.!?\n]{0,40}?\b(?:week[- ]to[- ]week|weekly|every week)\b/i;
      if (weeklyClause.test(m[0]) && !weeklyClause.test(sentence)
        && !/\b(?:not|never|won'?t|will not)\b[^.!?\n]{0,30}\bextend/i.test(m[0])) {
        sentence = `${sentence} — extended week to week while it remains on`;
      }
      if (sentence && !saleRecords.includes(sentence)) saleRecords.push(sentence);
    }
  }
  // Deduplicate: one page can carry a stale banner copy beside
  // the current one (PR232 rescan: 22 Dec + 31 Dec both in KB,
  // stale won). Keep only the latest end date record.
  if (saleRecords.length > 1) {
    const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
    const score = (s: string) => {
      const a = s.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)/i);
      const b = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})/i);
      const y = s.match(/\b((?:19|20)\d{2})\b/);
      const month = a ? MONTHS[a[2].toLowerCase()] : b ? MONTHS[b[1].toLowerCase()] : 0;
      const day = a ? +a[1] : b ? +b[2] : 0;
      return (y ? +y[1] : 0) * 10000 + month * 100 + day;
    };
    saleRecords.sort((x, y2) => score(y2) - score(x));
    saleRecords.length = 1;
  }
  const body = parts.join('')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/[ \t]+/g, ' ')
    .replace(/ \n/g, '\n')
    .replace(/\n /g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const fresh = saleRecords.filter((s) => !body.includes(s));
  // Structured ends/timezone beside the sentence (D17 mirror of
  // saas-core formatSalePolicyRecord; this package cannot depend
  // on saas-core). Yearless dates resolve to the closest year.
  const structured = (sentence: string): string => {
    const lines = [`Sale policy: ${sentence.replace(/[.\s]+$/, '')}.`];
    const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
    const OFFSETS: Record<string, number> = { AEDT: 11, AEST: 10, ACDT: 10.5, ACST: 9.5, AWST: 8, UTC: 0, GMT: 0, EST: -5, EDT: -4, PST: -8, PDT: -7, PKT: 5 };
    const a = sentence.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(?:\s+((?:19|20)\d{2}))?/i);
    const b = sentence.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:,?\s+((?:19|20)\d{2}))?/i);
    const day = a ? +a[1] : b ? +b[2] : 0;
    const month = a ? MONTHS[a[2].toLowerCase()] : b ? MONTHS[b[1].toLowerCase()] : 0;
    if (!day || !month) return lines.join('\n');
    let year = a?.[3] ? +a[3] : b?.[3] ? +b[3] : 0;
    if (!year) {
      const now = new Date();
      year = now.getUTCFullYear();
      let bestDist = Infinity;
      for (const cand of [year - 1, year, year + 1]) {
        const dist = Math.abs(Date.UTC(cand, month - 1, day) - now.getTime());
        if (dist < bestDist) { bestDist = dist; year = cand; }
      }
    }
    const tz = sentence.match(/\b(AEDT|AEST|ACDT|ACST|AWST|UTC|GMT|EST|EDT|PST|PDT|PKT)\b/)?.[1]?.toUpperCase();
    const time = sentence.match(/\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/i);
    let hour = 23; let minute = 59;
    if (time) {
      hour = +time[1]; minute = +time[2];
      const mer = (time[3] || '').toLowerCase();
      if (mer === 'pm' && hour < 12) hour += 12;
      if (mer === 'am' && hour === 12) hour = 0;
    }
    const offset = tz ? (OFFSETS[tz] ?? 0) : 0;
    const pad = (n: number) => String(n).padStart(2, '0');
    const sign = offset < 0 ? '-' : '+';
    const abs = Math.abs(offset);
    lines.push(`Sale ends at: ${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00${sign}${pad(Math.floor(abs))}:${pad(Math.round((abs % 1) * 60))}`);
    if (tz) lines.push(`Sale timezone: ${tz}`);
    if (/\b(?:auto[- ]?extends?|extended|extends|renewed|rolls? over)\b[^.!?\n]{0,40}?\b(?:week[- ]to[- ]week|weekly|every week)\b/i.test(sentence)
      && !/\b(?:not|never|won'?t|will not)\b[^.!?\n]{0,30}\bextend/i.test(sentence)) {
      lines.push('Sale auto-extends: weekly');
    }
    return lines.join('\n');
  };
  return fresh.length
    ? `${fresh.map(structured).join('\n')}\n\n${body}`
    : body;
}

export class TextParser implements DocumentParser {
  supports(sourceType: string): boolean {
    return sourceType === 'text' || sourceType === 'txt';
  }

  async parse(content: Buffer | string, originalName: string, tenantId: string, metadata?: Record<string, unknown>): Promise<ParsedDocument> {
    const text = typeof content === 'string' ? content : content.toString('utf-8');
    const contentHash = createHash('sha256').update(text).digest('hex');
    const lines = text.split('\n');
    const title = lines[0]?.replace(/^#\s*/, '').trim() || originalName.replace(/\.\w+$/, '');
    const headings = this.extractHeadings(lines);
    const lists = this.extractLists(lines);
    const tables = this.extractTables(lines);

    return {
      documentId: `${tenantId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      tenantId,
      sourceType: 'text',
      originalName,
      title,
      content: text,
      metadata: { ...metadata, lineCount: lines.length, charCount: text.length },
      contentHash,
      headings,
      lists,
      tables,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  protected extractHeadings(lines: string[]): ParsedDocument['headings'] {
    return lines
      .map((line, i) => {
        const hMatch = line.match(/^(#{1,6})\s+(.+)/);
        if (hMatch) return { level: hMatch[1].length, text: hMatch[2].trim(), position: i };
        const ulMatch = line.match(/^([A-Z][A-Z\s]+)$/);
        if (ulMatch && line.trim().length > 0 && line.trim().length < 100) return { level: 1, text: line.trim(), position: i };
        return null;
      })
      .filter((h): h is ParsedDocument['headings'][0] => h !== null);
  }

  private extractLists(lines: string[]): ParsedDocument['lists'] {
    const lists: ParsedDocument['lists'] = [];
    let currentList: { items: string[]; ordered: boolean; start: number } | null = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const ulMatch = line.match(/^[-*+]\s+(.+)/);
      const olMatch = line.match(/^\d+[.)]\s+(.+)/);
      if (ulMatch || olMatch) {
        if (!currentList) currentList = { items: [], ordered: !!olMatch, start: i };
        currentList.items.push((ulMatch || olMatch)![1].trim());
      } else if (currentList) {
        if (line.trim() === '') {
          lists.push({ items: currentList.items, ordered: currentList.ordered, position: currentList.start });
          currentList = null;
        } else if (currentList.items.length > 0) {
          currentList.items[currentList.items.length - 1] += ' ' + line.trim();
        }
      }
    }
    if (currentList) lists.push({ items: currentList.items, ordered: currentList.ordered, position: currentList.start });
    return lists;
  }

  private extractTables(lines: string[]): ParsedDocument['tables'] {
    const tables: ParsedDocument['tables'] = [];
    for (let i = 0; i < lines.length - 2; i++) {
      const sepMatch = lines[i + 1]?.match(/^[\s\|: -]+$/);
      if (sepMatch && lines[i].includes('|') && lines[i + 2]?.includes('|')) {
        const headers = lines[i].split('|').filter(s => s.trim()).map(s => s.trim());
        const rows: string[][] = [];
        for (let j = i + 2; j < lines.length && lines[j].includes('|'); j++) {
          rows.push(lines[j].split('|').filter(s => s.trim()).map(s => s.trim()));
        }
        tables.push({ headers, rows, position: i });
        break;
      }
    }
    return tables;
  }
}

export class MarkdownParser extends TextParser {
  supports(sourceType: string): boolean {
    return sourceType === 'markdown' || sourceType === 'md';
  }

  async parse(content: Buffer | string, originalName: string, tenantId: string, metadata?: Record<string, unknown>): Promise<ParsedDocument> {
    const doc = await super.parse(content, originalName, tenantId, metadata);
    doc.sourceType = 'markdown';
    doc.content = typeof content === 'string' ? content : content.toString('utf-8');
    const lines = doc.content.split('\n');
    doc.headings = this.extractHeadings(lines);
    doc.metadata = { ...doc.metadata, isMarkdown: true, codeBlocks: this.countCodeBlocks(lines) };
    return doc;
  }

  private countCodeBlocks(lines: string[]): number {
    let count = 0;
    for (const line of lines) {
      if (line.trim().startsWith('```')) count++;
    }
    return Math.floor(count / 2);
  }
}

export class HtmlParser implements DocumentParser {
  supports(sourceType: string): boolean {
    return sourceType === 'html' || sourceType === 'htm';
  }

  async parse(content: Buffer | string, originalName: string, tenantId: string, metadata?: Record<string, unknown>): Promise<ParsedDocument> {
    const html = typeof content === 'string' ? content : content.toString('utf-8');
    const contentHash = createHash('sha256').update(html).digest('hex');
    const visibleText = this.stripHtml(html);
    // Structured facts (product price/availability, FAQ, business
    // details) often exist only in JSON-LD — append them labelled.
    const structured = extractJsonLdText(html);
    const text = structured
      ? (visibleText ? `${visibleText}\n\n${structured}` : structured)
      : visibleText;
    const title = this.extractTitle(html) || originalName.replace(/\.\w+$/, '');
    const lines = text.split('\n').filter(l => l.trim());
    const headings = this.extractHeadings(html);
    const lists = this.extractLists(html);

    return {
      documentId: `${tenantId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      tenantId,
      sourceType: 'html',
      originalName,
      title,
      content: text,
      metadata: { ...metadata, rawHtml: html.slice(0, 500), charCount: text.length },
      contentHash,
      headings,
      lists,
      tables: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  private stripHtml(html: string): string {
    return stripHtmlLinear(html);
  }

  private extractTitle(html: string): string | null {
    const block = scanTagBlocks(html, new Set(['title']), 1)[0];
    return block && !block.inner.includes('<') ? block.inner.trim() : null;
  }

  private extractHeadings(html: string): ParsedDocument['headings'] {
    const headings: ParsedDocument['headings'] = [];
    let idx = 0;
    for (const block of scanTagBlocks(html, new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']))) {
      if (block.inner.includes('<')) continue;
      headings.push({
        level: parseInt(block.name[1], 10),
        text: this.stripHtml(block.inner).trim(),
        position: idx++,
      });
    }
    return headings;
  }

  private extractLists(html: string): ParsedDocument['lists'] {
    const lists: ParsedDocument['lists'] = [];
    let pos = 0;
    for (const [tag, ordered] of [['ul', false], ['ol', true]] as const) {
      for (const block of scanTagBlocks(html, new Set([tag]))) {
        const items = scanTagBlocks(block.inner, new Set(['li']))
          .map((li) => this.stripHtml(li.inner));
        lists.push({ items, ordered, position: pos++ });
      }
    }
    return lists;
  }
}

export class FaqParser implements DocumentParser {
  supports(sourceType: string): boolean {
    return sourceType === 'faq';
  }

  async parse(content: Buffer | string, originalName: string, tenantId: string, metadata?: Record<string, unknown>): Promise<ParsedDocument> {
    const text = typeof content === 'string' ? content : content.toString('utf-8');
    const contentHash = createHash('sha256').update(text).digest('hex');
    const pairs = this.parseQaPairs(text);
    const faqContent = pairs.map(p => `Q: ${p.question}\nA: ${p.answer}`).join('\n\n');
    const headings = pairs.map((p, i) => ({ level: 2, text: p.question, position: i * 2 }));

    return {
      documentId: `${tenantId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      tenantId,
      sourceType: 'faq',
      originalName,
      title: originalName.replace(/\.\w+$/, '') || 'FAQ Import',
      content: faqContent,
      metadata: { ...metadata, questionCount: pairs.length, format: 'q&a' },
      contentHash,
      headings,
      lists: [],
      tables: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  private parseQaPairs(text: string): Array<{ question: string; answer: string }> {
    const pairs: Array<{ question: string; answer: string }> = [];
    const lines = text.split('\n').map(l => l.trim()).filter(l => l);

    let currentQ: string | null = null;
    let currentA: string[] = [];

    for (const line of lines) {
      const qMatch = line.match(/^(?:Q:|Question:)\s*(.+)/i);
      const aMatch = line.match(/^(?:A:|Answer:)\s*(.+)/i);

      if (qMatch) {
        if (currentQ && currentA.length > 0) {
          pairs.push({ question: currentQ, answer: currentA.join('\n') });
        }
        currentQ = qMatch[1].trim();
        currentA = [];
      } else if (aMatch) {
        currentA.push(aMatch[1].trim());
      } else if (currentQ) {
        currentA.push(line);
      }
    }
    if (currentQ && currentA.length > 0) {
      pairs.push({ question: currentQ, answer: currentA.join('\n') });
    }
    return pairs;
  }
}

export class CsvFaqParser implements DocumentParser {
  supports(sourceType: string): boolean {
    return sourceType === 'csv';
  }

  async parse(content: Buffer | string, originalName: string, tenantId: string, metadata?: Record<string, unknown>): Promise<ParsedDocument> {
    const text = typeof content === 'string' ? content : content.toString('utf-8');
    const contentHash = createHash('sha256').update(text).digest('hex');
    const pairs = this.parseCsv(text);
    const faqContent = pairs.map(p => `Q: ${p.question}\nA: ${p.answer}`).join('\n\n');
    const headings = pairs.map((p, i) => ({ level: 2, text: p.question, position: i * 2 }));

    return {
      documentId: `${tenantId}_${Date.now()}_${randomUUID().slice(0, 8)}`,
      tenantId,
      sourceType: 'faq',
      originalName,
      title: originalName.replace(/\.\w+$/, '') || 'CSV FAQ Import',
      content: faqContent,
      metadata: { ...metadata, questionCount: pairs.length, format: 'csv' },
      contentHash,
      headings,
      lists: [],
      tables: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  private parseCsv(text: string): Array<{ question: string; answer: string }> {
    const pairs: Array<{ question: string; answer: string }> = [];
    const lines = text.split('\n').map(l => l.trim()).filter(l => l);
    if (lines.length === 0) return pairs;

    // Detect delimiter (comma or semicolon)
    const first = lines[0];
    const commaCount = (first.match(/,/g) || []).length;
    const semicolonCount = (first.match(/;/g) || []).length;
    const delimiter = semicolonCount >= commaCount ? ';' : ',';

    // Simple CSV parsing (handles quoted values)
    const parseLine = (line: string): string[] => {
      const result: string[] = [];
      let current = '';
      let inQuotes = false;
      for (const ch of line) {
        if (ch === '"') { inQuotes = !inQuotes; continue; }
        if (ch === delimiter && !inQuotes) { result.push(current.trim()); current = ''; continue; }
        current += ch;
      }
      result.push(current.trim());
      return result;
    };

    const startIndex = lines.length > 1 && lines[0].toLowerCase().includes('question') ? 1 : 0;

    for (let i = startIndex; i < lines.length; i++) {
      const cols = parseLine(lines[i]);
      if (cols.length >= 2 && cols[0] && cols[1]) {
        pairs.push({ question: cols[0], answer: cols[1] });
      }
    }

    return pairs;
  }
}

/**
 * True when a string is corrupted binary (e.g. a PDF/DOCX file run through
 * a UTF-8 text decode) rather than readable extracted text. Such content
 * must parse to empty so the pipeline marks the document failed — indexing
 * replacement-character garbage as knowledge is worse than failing.
 */
export function looksLikeCorruptedBinary(text: string): boolean {
  if (!text) return false;
  const sample = text.slice(0, 8192);
  let bad = 0;
  for (const ch of sample) {
    const code = ch.codePointAt(0) || 0;
    if (code === 0xfffd || (code < 0x20 && ch !== '\n' && ch !== '\r' && ch !== '\t')) bad += 1;
  }
  return bad > 8 && bad / sample.length > 0.02;
}

export class PdfParser implements DocumentParser {
  supports(sourceType: string): boolean {
    return sourceType === 'pdf';
  }

  async parse(content: Buffer | string, originalName: string, tenantId: string, metadata?: Record<string, unknown>): Promise<ParsedDocument> {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const text = buffer.toString('utf-8').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
    const contentHash = createHash('sha256').update(buffer).digest('hex');
    const extractedText = this.extractPdfText(text);
    const lines = extractedText.split('\n').filter(l => l.trim());
    const title = metadata?.title as string || originalName.replace(/\.\w+$/, '');
    const headings = lines
      .map((l, i) => l.match(/^[A-Z\s]{4,}$/) ? { level: 1, text: l.trim(), position: i } : null)
      .filter((h): h is ParsedDocument['headings'][0] => h !== null);

    return {
      documentId: `${tenantId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      tenantId,
      sourceType: 'pdf',
      originalName,
      title,
      content: extractedText,
      metadata: { ...metadata, charCount: extractedText.length, lineCount: lines.length, rawPdfLike: true },
      contentHash,
      headings,
      lists: [],
      tables: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  private extractPdfText(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('%PDF-')) {
      // Raw PDF bytes sent as a string: only uncompressed text-showing
      // operators are recoverable. FlateDecode streams (almost every
      // real PDF) cannot be recovered from a UTF-8-decoded string, so
      // return empty and let the pipeline fail the document honestly
      // instead of indexing PDF structure garbage. Clients must send
      // extracted text (the web UI extracts in the browser).
      const out: string[] = [];
      // Linear token scan (the old /\[[\s\S]*?\]\s*TJ/ regex was
      // quadratic on '[' floods). Strings are collected as they are
      // scanned; a TJ array emits its pending strings, a Tj emits
      // its single string. '[' inside a string literal is data.
      let pending: string[] = [];
      let inArray = false;
      let i = 0;
      const unescape = (t: string) =>
        t.replace(/\\([()\\])/g, '$1').replace(/\\n/g, '\n');
      while (i < raw.length) {
        const c = raw[i];
        if (c === '(') {
          let j = i + 1;
          let closed = false;
          while (j < raw.length) {
            const cj = raw[j];
            if (cj === '\\') { j += 2; continue; }
            if (cj === ')') { closed = true; break; }
            if (cj === '(') break;
            j++;
          }
          if (!closed) { i++; continue; }
          const text = unescape(raw.slice(i + 1, j));
          const after = raw.slice(j + 1, j + 8);
          if (!inArray && /^\s*Tj\b/.test(after)) {
            if (text.trim()) out.push(text);
          } else if (inArray) {
            pending.push(text);
          }
          i = j + 1;
          continue;
        }
        if (c === '[') { inArray = true; pending = []; i++; continue; }
        if (c === ']') {
          if (inArray && /^\s*TJ\b/.test(raw.slice(i + 1, i + 8))) {
            const joined = pending.join('');
            if (joined.trim()) out.push(joined);
          }
          inArray = false;
          pending = [];
          i++;
          continue;
        }
        i++;
      }
      return out.join('\n').trim();
    }
    if (looksLikeCorruptedBinary(raw)) return '';
    // Already-extracted plain text (browser extractor / API caller):
    // pass through untouched — the old regex stripped parentheses and
    // every non-ASCII character (e.g. Urdu) from real content.
    return trimmed.replace(/\r\n/g, '\n');
  }
}

export class DocxParser implements DocumentParser {
  supports(sourceType: string): boolean {
    return sourceType === 'docx';
  }

  async parse(content: Buffer | string, originalName: string, tenantId: string, metadata?: Record<string, unknown>): Promise<ParsedDocument> {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const contentHash = createHash('sha256').update(buffer).digest('hex');
    const text = buffer.toString('utf-8');
    const extracted = this.extractDocxText(text);
    const lines = extracted.split('\n').filter(l => l.trim());

    return {
      documentId: `${tenantId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      tenantId,
      sourceType: 'docx',
      originalName,
      title: metadata?.title as string || originalName.replace(/\.\w+$/, ''),
      content: extracted,
      metadata: { ...metadata, charCount: extracted.length },
      contentHash,
      headings: [],
      lists: [],
      tables: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  private extractDocxText(raw: string): string {
    const textParts = scanTagBlocks(raw, new Set(['w:t']))
      .filter((b) => !b.inner.includes('<'))
      .map((b) => b.inner);
    if (textParts.length > 0) {
      return textParts.join(' ')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/\s+/g, ' ').trim();
    }
    const trimmed = raw.trim();
    if (!trimmed) return '';
    // A real .docx is a ZIP (PK\x03\x04) whose document.xml is compressed;
    // as a JSON string it is unrecoverable corrupted binary. XML without
    // any <w:t> likewise has no document text. Both parse to empty so
    // the pipeline fails the document instead of publishing zero chunks
    // as success. Clients must send extracted text.
    if (trimmed.startsWith('PK\x03\x04') || trimmed.startsWith('<') || looksLikeCorruptedBinary(raw)) {
      return '';
    }
    // Already-extracted plain text: pass through (previously this
    // returned '' because plain text contains no <w:t> tags).
    return trimmed.replace(/\r\n/g, '\n');
  }
}


// ─── Structured data (JSON-LD + Shopify product records) ──────────
//
// Product facts (price, variants, availability) often live only in
// JSON-LD or the storefront product feed, not in visible page text.
// Extract them as clearly labelled lines so chunking/retrieval can
// surface an exact price instead of the model guessing one.

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return stripTags(value, ' ').replace(/\s+/g, ' ').trim();
  if (typeof value === 'number') return String(value);
  const rec = asRecord(value);
  if (rec) return textOf(rec.name ?? rec['@value'] ?? '');
  return '';
}

function offerLines(offers: unknown): string[] {
  const lines: string[] = [];
  const list = Array.isArray(offers) ? offers : offers ? [offers] : [];
  for (const raw of list) {
    const offer = asRecord(raw);
    if (!offer) continue;
    const spec = asRecord(offer.priceSpecification);
    const price = textOf(offer.price ?? offer.lowPrice ?? spec?.price ?? '');
    const high = textOf(offer.highPrice ?? '');
    const currency = textOf(offer.priceCurrency ?? spec?.priceCurrency ?? '');
    const availability = textOf(offer.availability ?? '');
    const availLabel = availability ? availability.split('/').pop() : '';
    const label = textOf(offer.name ?? offer.sku ?? '');
    const prefix = label ? `${label} ` : '';
    // Out-of-stock first so a chunk split cannot separate the price
    // from the fact it cannot be bought; never emit a bare price whose
    // currency is unknown (agent would assume the tenant currency).
    if (availLabel && /outofstock|soldout/i.test(availLabel)) lines.push(`${prefix}Availability: ${availLabel}`);
    if (price) {
      lines.push(currency
        ? `${prefix}Price: ${currency} ${price}${high && high !== price ? ` - ${high}` : ''}`
        : `${prefix}Price: ${price}${high && high !== price ? ` - ${high}` : ''} (currency unconfirmed)`);
    }
    if (availLabel && !/outofstock|soldout/i.test(availLabel)) {
      lines.push(`${prefix}Availability: ${availLabel}`);
    }
    const url = textOf(offer.url ?? '');
    if (url) lines.push(`URL: ${url}`);
  }
  return lines;
}

/** Fasttrack card-image normalize: protocol-relative CDN URLs
 *  (//cdn.shopify.com/…) become https; anything not http(s) after
 *  that is dropped rather than stored as a broken Image line. */
function normalizeImageUrl(raw: string): string {
  const url = raw.trim();
  if (url.startsWith('//')) return `https:${url}`;
  return /^https?:\/\//i.test(url) ? url : '';
}

/** Page base for resolving relative image URLs: the canonical link
 *  or og:url, both absolute on real store pages. Without it a
 *  relative og:image ("/img/vest.jpg" — common on generic shops)
 *  was dropped and the card rendered the letter placeholder. */
function pageBaseUrl(html: string): string {
  for (const tag of scanOpeningTags(html, 'link')) {
    if (!/rel\s*=\s*["'][^"']*canonical/i.test(tag.attrs)) continue;
    const m = tag.attrs.match(/href\s*=\s*["']([^"']+)["']/i);
    if (m && /^https?:\/\//i.test(m[1].trim())) return m[1].trim();
  }
  for (const tag of scanOpeningTags(html, 'meta')) {
    if (!/property\s*=\s*["']og:url["']/i.test(tag.attrs)) continue;
    const m = tag.attrs.match(/content\s*=\s*["']([^"']+)["']/i);
    if (m && /^https?:\/\//i.test(m[1].trim())) return m[1].trim();
  }
  return '';
}

function resolveImageUrl(raw: string, base: string): string {
  const absolute = normalizeImageUrl(raw);
  if (absolute) return absolute;
  const trimmed = raw.trim();
  if (!trimmed || !base || /^(?:data|javascript|vbscript):/i.test(trimmed)) return '';
  try {
    const resolved = new URL(trimmed, base);
    return /^https?:$/.test(resolved.protocol) ? resolved.href : '';
  } catch { return ''; }
}

/** og:image / twitter:image of the page, for a JSON-LD product
 *  block with no image of its own (rescan prep: generic product
 *  pages otherwise scan with no Image line and cards fall back to
 *  placeholders). Relative values resolve against the page base. */
function ogImageUrl(html: string): string {
  const base = pageBaseUrl(html);
  for (const tag of scanOpeningTags(html, 'meta')) {
    if (!/(?:property|name)\s*=\s*["'](?:og:image|twitter:image)["']/i.test(tag.attrs)) continue;
    const m = tag.attrs.match(/content\s*=\s*["']([^"']+)["']/i);
    if (m) {
      const resolved = resolveImageUrl(m[1], base);
      if (resolved) return resolved;
    }
  }
  return '';
}

/** Extract labelled product/FAQ/business facts from JSON-LD blocks. */
export function extractJsonLdText(html: string): string {
  const blocks = scanTagBlocks(html, new Set(['script']))
    .filter((b) => /type=["']application\/ld\+json["']/i.test(b.attrs))
    .map((b) => b.inner);
  const out: string[] = [];
  const seen = new Set<string>();

  const pushBlock = (lines: string[]) => {
    const clean = lines.filter(Boolean);
    if (clean.length === 0) return;
    const key = clean.join('|').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean.join('\n'));
  };

  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const obj = asRecord(node);
    if (!obj) return;
    const type = (Array.isArray(obj['@type']) ? obj['@type'].map(textOf).join(' ') : textOf(obj['@type'])).toLowerCase();
    const name = textOf(obj.name);

    if (/(^|\b)(product|service|course|menuitem|event|softwareapplication)(\b|$)/.test(type) && name) {
      const lines = [`Product: ${name}`];
      const description = textOf(obj.description);
      if (description) lines.push(`Description: ${description.slice(0, 600)}`);
      const brand = textOf(obj.brand);
      if (brand) lines.push(`Brand: ${brand}`);
      const sku = textOf(obj.sku ?? obj.mpn ?? '');
      if (sku) lines.push(`SKU: ${sku}`);
      lines.push(...offerLines(obj.offers));
      const url = textOf(obj.url);
      if (url && !lines.some((l) => l.startsWith('URL:'))) lines.push(`URL: ${url}`);
      const rawImage = Array.isArray(obj.image) ? obj.image[0] : obj.image;
      const imageUrl = resolveImageUrl(
        textOf(asRecord(rawImage)?.url ?? rawImage ?? ''), pageBaseUrl(html))
        || ogImageUrl(html);
      if (imageUrl) lines.push(`Image: ${imageUrl}`);
      pushBlock(lines);
    } else if (type.includes('faqpage')) {
      const entities = Array.isArray(obj.mainEntity) ? obj.mainEntity : [];
      for (const raw of entities) {
        const qa = asRecord(raw);
        if (!qa) continue;
        const question = textOf(qa.name);
        const answer = textOf(asRecord(qa.acceptedAnswer)?.text ?? '');
        if (question && answer) pushBlock([`Q: ${question}`, `A: ${answer.slice(0, 800)}`]);
      }
    } else if (/(organization|localbusiness|store|restaurant|dentist|clinic|shop)/.test(type) && name) {
      const lines = [`Business: ${name}`];
      const description = textOf(obj.description);
      if (description) lines.push(`Description: ${description.slice(0, 400)}`);
      const phone = textOf(obj.telephone);
      if (phone) lines.push(`Phone: ${phone}`);
      const email = textOf(obj.email);
      if (email) lines.push(`Email: ${email}`);
      const address = asRecord(obj.address);
      if (address) {
        const parts = [address.streetAddress, address.addressLocality, address.addressRegion, address.postalCode, address.addressCountry]
          .map(textOf).filter(Boolean);
        if (parts.length) lines.push(`Address: ${parts.join(', ')}`);
      }
      const hours = obj.openingHours;
      const hoursText = Array.isArray(hours) ? hours.map(textOf).filter(Boolean).join('; ') : textOf(hours);
      if (hoursText) lines.push(`Opening hours: ${hoursText}`);
      const url = textOf(obj.url);
      if (url) lines.push(`URL: ${url}`);
      pushBlock(lines);
    } else if (type.includes('offer') && (obj.price !== undefined || obj.lowPrice !== undefined)) {
      pushBlock([name ? `Offer: ${name}` : 'Offer:', ...offerLines(obj)]);
    }

    for (const value of Object.values(obj)) walk(value);
  };

  for (const block of blocks) {
    const raw = block.trim();
    try { walk(JSON.parse(raw)); } catch { /* malformed JSON-LD — skip */ }
  }
  return out.join('\n\n');
}

/** Max length of any URL the crawler will queue, fetch or store
 *  (hunt 1353; mirrors MAX_CRAWL_URL_CHARS in saas-core scanner). */
export const CRAWLER_MAX_URL_CHARS = 2048;

export interface ShopifyProductRecord {
  title: string;
  url: string;
  content: string;
}

/**
 * Format a Shopify-style /products.json payload as labelled product
 * records (title, price, variants, availability, URL). Returns [] for
 * non-Shopify payloads.
 */
export function formatShopifyProducts(payload: unknown, origin: string, currency?: string): ShopifyProductRecord[] {
  const root = asRecord(payload);
  const products = root && Array.isArray(root.products) ? root.products : null;
  if (!products) return [];
  const records: ShopifyProductRecord[] = [];
  for (const raw of products) {
    const product = asRecord(raw);
    if (!product) continue;
    const title = textOf(product.title);
    const handle = textOf(product.handle);
    if (!title || !handle) continue;
    const url = `${origin.replace(/\/$/, '')}/products/${handle}`;
    if (url.length > CRAWLER_MAX_URL_CHARS) continue;
    const lines = [`Product: ${title}`, `URL: ${url}`];
    const type = textOf(product.product_type);
    if (type) lines.push(`Type: ${type}`);
    const vendor = textOf(product.vendor);
    if (vendor) lines.push(`Brand: ${vendor}`);
    const tags = Array.isArray(product.tags)
      ? product.tags.map(textOf).filter(Boolean).join(', ')
      : textOf(product.tags);
    if (tags) lines.push(`Tags: ${tags}`);
    const description = textOf(product.body_html ?? product.description ?? '');
    if (description) lines.push(`Description: ${description.slice(0, 800)}`);

    const variants = (Array.isArray(product.variants) ? product.variants : [])
      .map(asRecord).filter((v): v is Record<string, unknown> => !!v);
    const allOutOfStock = variants.length > 0 && variants.every((v) => v.available === false);
    if (allOutOfStock) lines.push('Availability: Out of stock');
    const purchasable = variants.filter((v) => v.available !== false);
    const priceSource = purchasable.length > 0 ? purchasable : variants;
    const prices = priceSource.map((v) => parseFloat(textOf(v.price))).filter((n) => Number.isFinite(n));
    if (prices.length > 0) {
      const min = Math.min(...prices);
      const max = Math.max(...prices);
      const prefix = currency ? `${currency} ` : '';
      const suffix = currency ? '' : ' (currency unconfirmed)';
      lines.push(max > min
        ? `Price: ${prefix}${min.toFixed(2)} - ${prefix}${max.toFixed(2)}${suffix}`
        : `Price: ${prefix}${min.toFixed(2)}${suffix}`);
    }
    for (const variant of variants.slice(0, 20)) {
      const vTitle = textOf(variant.title);
      const vPrice = textOf(variant.price);
      const compare = textOf(variant.compare_at_price ?? '');
      const available = variant.available;
      const parts = [
        vTitle && vTitle !== 'Default Title' ? `Variant: ${vTitle}` : 'Variant: Default',
        vPrice ? `Price: ${currency ? currency + ' ' : ''}${vPrice}${currency ? '' : ' (currency unconfirmed)'}` : '',
        compare && compare !== vPrice ? `Compare-at price: ${currency ? currency + ' ' : ''}${compare}` : '',
        typeof available === 'boolean' ? `Availability: ${available ? 'In stock' : 'Out of stock'}` : '',
      ].filter(Boolean);
      lines.push(parts.join(' | '));
    }
    // Card images: mirror saas-core structured-data — this copy
    // drifted and dropped the Image line, so cards rendered
    // letter placeholders despite real store photos.
    const images = (Array.isArray(product.images) ? product.images : [])
      .map(asRecord).filter((i): i is Record<string, unknown> => !!i);
    const imageField = asRecord(product.image);
    const featured = asRecord(product.featured_image);
    // featured_image / image also arrive as bare strings in some
    // Shopify payloads; a ?? chain ending in '' would shadow them.
    const imageSrc = [images[0]?.src, imageField?.src, featured?.src,
      product.featured_image, product.image]
      .map((v) => textOf(v)).find((v) => v) || '';
    const normalizedImage = normalizeImageUrl(imageSrc)
      || (imageSrc.startsWith('/') ? (() => { try { return new URL(imageSrc, origin).href; } catch { return ''; } })() : '');
    if (normalizedImage) lines.push(`Image: ${normalizedImage}`);
    if (!allOutOfStock && variants.some((v) => v.available === true)) {
      lines.push('Availability: In stock');
    }
    records.push({ title, url, content: lines.join('\n') });
  }
  return records;
}

/**
 * SSRF check for one sitemap fetch hop: http/https only, standard port
 * only, no embedded credentials, no private literal host, and every DNS
 * answer public (full IPv4/IPv6 classification in ./ssrf — the old
 * regex list missed NAT64, multicast, hex-mapped and bracketed forms).
 * Child sitemap URLs come from the scanned site's own sitemap index, so
 * they are attacker-controlled exactly like the entry URL.
 */
async function resolveSitemapUrlPublic(rawUrl: string, allowPrivateHosts: boolean, dnsLookupImpl?: DnsLookupAll): Promise<ResolvedPublicUrl | null> {
  try {
    // Ops 1353: keep the validated address set so the pinned fetch
    // does not resolve the same host a second time per hop.
    return await resolvePublicUrlGuard(rawUrl, { allowPrivateHosts, lookupImpl: dnsLookupImpl });
  } catch {
    return null;
  }
}

const SITEMAP_MAX_BYTES = 2 * 1024 * 1024;

/** Fetch one sitemap document: manual redirects re-validated per hop,
 *  15s timeout, body streamed with a hard cap. */
async function fetchSitemapText(
  sitemapUrl: string,
  fetchImpl: typeof fetch | undefined,
  headers: Record<string, string>,
  allowPrivateHosts: boolean,
  dnsLookupImpl?: DnsLookupAll,
): Promise<string | null> {
  let currentUrl = sitemapUrl;
  for (let hop = 0; hop <= 5; hop++) {
    const resolved = await resolveSitemapUrlPublic(currentUrl, allowPrivateHosts, dnsLookupImpl);
    if (!resolved) return null;
    const validated = resolved.url;
    let response: Response;
    try {
      const init: RequestInit = {
        signal: AbortSignal.timeout(15000),
        headers: { 'User-Agent': 'BurFlowBot/1.0 (+https://burflow.com/bot)', ...headers },
        redirect: 'manual',
      };
      // Pinned to the validated addresses by default (no rebinding
      // window); an injected fetchImpl is a test seam. The timeout
      // signal stays armed through the body read below.
      response = fetchImpl
        ? await fetchImpl(validated.toString(), init)
        : await fetchPublicUrl(validated, init, { allowPrivateHosts, lookupImpl: dnsLookupImpl, resolved });
    } catch { return null; }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      try { await (response as any).body?.cancel?.(); } catch { /* best effort */ }
      if (!location) return null;
      let target: URL;
      try { target = new URL(location, validated); } catch { return null; }
      // Cross-origin/downgrade sitemap redirect: never fetch foreign
      // sitemap content as this site's (security3).
      let initial: URL;
      try { initial = new URL(sitemapUrl); } catch { return null; }
      if (!isAllowedRedirectTarget(initial, target)) return null;
      if (target.toString().length > CRAWLER_MAX_URL_CHARS) return null;
      currentUrl = target.toString();
      continue;
    }
    if (!response.ok) return null;
    const reader = (response as any).body?.getReader?.();
    if (!reader) return (await response.text()).slice(0, SITEMAP_MAX_BYTES);
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const room = SITEMAP_MAX_BYTES - total;
        chunks.push(value.length > room ? value.subarray(0, room) : value);
        total += value.length;
        if (total >= SITEMAP_MAX_BYTES) {
          try { await reader.cancel(); } catch { /* already closed */ }
          break;
        }
      }
    } catch { /* partial sitemap still yields URLs */ }
    return new TextDecoder('utf-8', { fatal: false })
      .decode(Buffer.concat(chunks))
      .slice(0, SITEMAP_MAX_BYTES);
  }
  return null;
}

/**
 * Ops 1653: a <loc> value may be CDATA-wrapped — valid XML that
 * real sitemap generators emit
 * (<loc><![CDATA[https://shop.example/shipping]]></loc>). The old
 * '<'-in-inner check skipped every such loc, so a CDATA sitemap
 * seeded nothing and a CDATA child-sitemap loc was never fetched:
 * sitemap-only pages silently absent from the crawl
 * (silent-absence class, mirrors saas-core website-scanner).
 * Unwrap CDATA sections (content is literal, no entity decode);
 * any other markup inside <loc> still drops the loc.
 */
function sitemapLocText(inner: string): string | null {
  const trimmed = inner.trim();
  if (trimmed.startsWith('<![CDATA[')) {
    let rest = trimmed;
    let text = '';
    while (rest.startsWith('<![CDATA[')) {
      const end = rest.indexOf(']]>', 9);
      if (end === -1) return null;
      text += rest.slice(9, end);
      rest = rest.slice(end + 3).trimStart();
    }
    return rest === '' ? text.trim() : null;
  }
  if (trimmed.includes('<')) return null;
  return trimmed.replace(/&amp;/gi, '&');
}

/** Exported for SSRF regression tests. */
export async function parseSitemapUrl(
  sitemapUrl: string,
  depth = 0,
  budget: { remaining: number; childSitemapsLeft: number } = { remaining: 1000, childSitemapsLeft: 12 },
  fetchImpl?: typeof fetch,
  headers: Record<string, string> = {},
  allowPrivateHosts = false,
  rootHost?: string,
  dnsLookupImpl?: DnsLookupAll,
): Promise<string[]> {
  // P2-2: child sitemaps are fetched only when same-site (host or
  // www/apex) as the site being crawled — checked BEFORE any fetch,
  // so a sitemap index cannot make BurFlow GET third-party URLs.
  const siteKey = (h: string) => h.toLowerCase().replace(/^www\./, '');
  let effectiveRootHost = rootHost;
  if (!effectiveRootHost) {
    try { effectiveRootHost = new URL(sitemapUrl).hostname; } catch { effectiveRootHost = ''; }
  }
  if (depth > 3 || budget.remaining <= 0) return [];
  const urls: string[] = [];
  try {
    const xml = await fetchSitemapText(sitemapUrl, fetchImpl, headers, allowPrivateHosts, dnsLookupImpl);
    if (!xml) return urls;
    // Child sitemaps first (index files): product/collection sitemaps
    // before blog/page sitemaps, and only a bounded number of them, so
    // a huge sitemap index cannot eat the whole crawl job.
    const childSitemaps: string[] = [];
    let sawSitemapIndex = false;
    for (const block of scanTagBlocks(xml, new Set(['sitemap']))) {
      const loc = scanTagBlocks(block.inner, new Set(['loc']), 1)[0];
      const child = loc ? sitemapLocText(loc.inner) : null;
      if (child === null) continue;
      sawSitemapIndex = true;
      if (child.length > CRAWLER_MAX_URL_CHARS) continue;
      try {
        const parsed = new URL(child);
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
          || siteKey(parsed.hostname) !== siteKey(effectiveRootHost || '')) continue;
      } catch { continue; }
      childSitemaps.push(child);
    }
    if (sawSitemapIndex) {
      const rank = (u: string) => /product/i.test(u) ? 0 : /collection|categor/i.test(u) ? 1 : /page/i.test(u) ? 2 : 3;
      childSitemaps.sort((a, b) => rank(a) - rank(b));
      for (const child of childSitemaps) {
        if (budget.remaining <= 0 || budget.childSitemapsLeft <= 0) break;
        budget.childSitemapsLeft--;
        const childUrls = await parseSitemapUrl(child, depth + 1, budget, fetchImpl, headers, allowPrivateHosts, effectiveRootHost, dnsLookupImpl);
        urls.push(...childUrls);
      }
      return [...new Set(urls)].slice(0, 1000);
    }
    for (const loc of scanTagBlocks(xml, new Set(['loc']))) {
      if (budget.remaining <= 0) break;
      const href = sitemapLocText(loc.inner);
      if (href === null) continue;
      if (href.length > CRAWLER_MAX_URL_CHARS) continue;
      if (href.startsWith('http')) {
        urls.push(href);
        budget.remaining--;
      }
    }
  } catch {}
  return [...new Set(urls)];
}

/** Max /products.json records indexed per crawl; overflow is warned, never silent. */
export const PRODUCT_FEED_CAP = 100;

export interface CrawlOptions {
  respectRobotsTxt?: boolean;
  maxDepth?: number;
  maxPages?: number;
  useSitemap?: boolean;
  onProgress?: (pagesCrawled: number, queueRemaining: number) => void;
  /** Non-fatal crawl warnings the caller must surface (e.g. feed truncation). */
  onWarning?: (warning: string) => void;
  /** Parallel page fetches (default 4, capped at 8). */
  concurrency?: number;
  /** Tenant locale for Accept-Language, e.g. 'en-AU'. */
  locale?: string;
  /** Tenant currency, e.g. 'AUD' — sent as storefront currency cookie. */
  currency?: string;
  /** Per-page fetch timeout (default 15000ms). */
  perPageTimeoutMs?: number;
  /** Try the Shopify-style /products.json feed (default true). */
  includeProductFeed?: boolean;
  /** Test seam. */
  fetchImpl?: typeof fetch;
  /** Test/dev seam: allow private hosts and skip DNS validation. */
  allowPrivateHosts?: boolean;
  /**
   * Resolver seam (ops 1032, mirrors scanner dnsLookupImpl): without
   * it every validation did a real DNS lookup — allowPrivateHosts
   * still resolves to pin the connection — so *.test/*.example test
   * harnesses ate wall-clock budgets on the host resolver (the
   * scanner-p1 flake class). Answers are still SSRF-checked.
   */
  dnsLookupImpl?: DnsLookupAll;
  /** Whole-crawl wall-clock budget override (default 120s). */
  wallClockBudgetMs?: number;
  /** Cap on total extracted document text per crawl (chars). */
  maxTotalTextChars?: number;
  /**
   * Caller cancellation (job timeout / worker shutdown). Aborting
   * stops in-flight fetches and the crawl loop; crawl() then throws
   * instead of returning partial pages, so a timed-out job can never
   * persist/sweep knowledge after being marked failed.
   */
  signal?: AbortSignal;
}

/** Max links taken from one page (scanner P1-2: link-farm pages). */
export const CRAWLER_MAX_LINKS_PER_PAGE = 500;
export const CRAWLER_MAX_TOTAL_TEXT_CHARS = 16_000_000;

function normalizeUrl(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    let host = u.hostname.toLowerCase();
    if (host.startsWith('www.')) host = host.slice(4);
    let path = u.pathname.replace(/\/+$/, '').replace(/\/index\.\w+$/, '') || '/';
    path = path.replace(/\.\w+$/, '');
    const stripped = u.search
      .split('&')
      .filter(p => !/^(utm_|fbclid|gclid|ref|mc_cid|mc_eid|_ga|_gl)=/.test(p))
      .join('&');
    const norm = `${host}${path}${stripped ? '?' + stripped : ''}`;
    return norm;
  } catch {
    return urlStr;
  }
}

const CHALLENGE_SIGNATURES = [
  /just a moment/i, /verify you are human/i, /checking your browser/i,
  /turnstile/i, /cf-challenge/i, /_cf_chl/i,
  /request blocked by security/i, /ddos protection by cloudflare/i,
  /enable javascript to continue/i, /enable javascript and cookies to continue/i,
];
const SOFT_404_TITLES = /404|not found|page not found|access denied|error|oops/i;
const BOILERPLATE_NAV = /^(menu|navigation|header|footer|sidebar|cookie|copyright|©|all rights reserved)/i;
const TRACKING_PARAMS = /^(utm_|fbclid|gclid|ref|mc_cid|_ga|_gl)/;

function isChallengeOrBlocked(text: string, title: string): boolean {
  if (CHALLENGE_SIGNATURES.some(re => re.test(text))) return true;
  if (SOFT_404_TITLES.test(title)) return true;
  return false;
}

const CURRENCY_AMOUNT_RE = /(?:A\$|US\$|NZ\$|CA\$|\$|€|£|₹|Rs\.?|AUD|USD|EUR|GBP|PKR)\s?\d[\d,]*(?:\.\d{1,2})?/g;

/** Price-table / product-listing pages: short lines, many amounts. */
export function looksLikePriceTable(text: string, rawHtml?: string): boolean {
  const amounts = text.match(CURRENCY_AMOUNT_RE) || [];
  if (amounts.length >= 3) return true;
  if (amounts.length >= 1 && /<table[\s>]/i.test(rawHtml || '')) return true;
  if (/^Product:/m.test(text) && amounts.length >= 1) return true;
  return false;
}

function contentQualityScore(text: string, rawHtml?: string): { score: number; reason?: string } {
  const len = text.length;
  // A pricing table is exactly what visitors ask about — never drop it
  // for being short or nav-heavy.
  if (looksLikePriceTable(text, rawHtml) && len >= 60) return { score: 5 };
  if (len < 200) return { score: 0, reason: 'too_short' };
  const pTags = (rawHtml?.match(/<p[\s>]/gi) || []).length;
  const wordCount = text.split(/\s+/).length;
  if (wordCount < 50) return { score: 0, reason: 'too_few_words' };
  
  const lowerText = text.toLowerCase();
  if (lowerText.includes('cookie') && (lowerText.includes('accept') || lowerText.includes('consent')) && len < 800) {
    return { score: 0, reason: 'cookie_banner' };
  }
  if (lowerText.includes('please log in') || lowerText.includes('sign in to continue') || lowerText.includes('login required')) {
    return { score: 0, reason: 'login_wall' };
  }

  const lines = text.split('\n').filter(l => l.trim());
  const shortLines = lines.filter(l => l.split(' ').length <= 2 && l.length < 20).length;
  if (lines.length > 5 && (shortLines / lines.length) > 0.6 && !looksLikePriceTable(text, rawHtml)) {
    return { score: 0, reason: 'nav_heavy' };
  }

  const uniqueLines = new Set(lines.map(l => l.trim().toLowerCase()));
  const boilerplateRatio = 1 - (uniqueLines.size / Math.max(lines.length, 1));
  if (boilerplateRatio > 0.9) return { score: 0, reason: 'high_boilerplate' };
  return { score: Math.min(10, Math.floor(wordCount / 100) + (pTags > 3 ? 3 : pTags > 0 ? 1 : 0)) };
}

export class WebsiteCrawler implements WebCrawler {
  private static SCHEME_ALLOW = new Set(['http:', 'https:']);
  private static MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
  private static FIRST_BYTE_TIMEOUT_MS = 8000;
  private static TOTAL_TIMEOUT_MS = 20000;
  private static MAX_REDIRECTS = 5;
  private static CIRCUIT_BREAKER_THRESHOLD = 3;
  private static CIRCUIT_BREAKER_TIMEOUT_MS = 60000;

  private hostFailures = new Map<string, number>();
  private hostCircuitOpen = new Map<string, number>();
  private robotsCache = new Map<string, { rules: RobotsRules; fetchedAt: number }>();
  private contentHashes = new Set<string>();
  private _brandSignals: Record<string, unknown> | null = null;
  /** Options for the in-flight crawl (one crawl per instance at a time). */
  private activeOptions: CrawlOptions = {};

  private extractBrandSignals(html: string, urlStr: string): Record<string, unknown> {
    const signals: Record<string, unknown> = {};
    
    // Tag-scan attr extraction: the old <meta[^>]*...[^>]*> regexes
    // were quadratic on '<meta' floods in a fetched page.
    const metaContent = (key: 'property' | 'name', value: string): string | null => {
      for (const tag of scanOpeningTags(html, 'meta')) {
        const m = tag.attrs.match(new RegExp(`${key}=["']${value}["'][^>]*content=["']([^"']+)["']`, 'i'));
        if (m) return m[1];
      }
      return null;
    };
    const linkHref = (rel: string): string | null => {
      for (const tag of scanOpeningTags(html, 'link')) {
        const m = tag.attrs.match(new RegExp(`rel=["'](?:${rel})["'][^>]*href=["']([^"']+)["']`, 'i'));
        if (m) return m[1];
      }
      return null;
    };
    const ogImage = metaContent('property', 'og:image');
    const ogTitle = metaContent('property', 'og:title');
    const ogDesc = metaContent('property', 'og:description');
    const ogSiteName = metaContent('property', 'og:site_name');
    const themeColor = metaContent('name', 'theme-color');
    const appleIcon = linkHref('apple-touch-icon');
    const favicon = linkHref('shortcut icon|icon');
    const h1Block = scanTagBlocks(html, new Set(['h1']), 1)[0];

    if (ogImage) signals.ogImage = ogImage;
    if (ogTitle) signals.ogTitle = ogTitle;
    if (ogDesc) signals.ogDescription = ogDesc;
    if (ogSiteName) signals.ogSiteName = ogSiteName;
    if (themeColor) signals.themeColor = themeColor;
    
    // Logo detection
    if (appleIcon) {
      signals.logoUrl = appleIcon;
    } else {
      let logoSrc: string | null = null;
      for (const tag of scanOpeningTags(html, 'img')) {
        const m = tag.attrs.match(/src=["']([^"']*(?:logo)[^"']*)["']/i);
        if (m) { logoSrc = m[1]; break; }
      }
      if (!logoSrc) {
        for (const tag of scanOpeningTags(html, 'img')) {
          const m = tag.attrs.match(/alt=["'][^"']*(?:logo)[^"']*["'][^>]*src=["']([^"']+)["']/i);
          if (m) { logoSrc = m[1]; break; }
        }
      }
      if (logoSrc) {
        try {
          signals.logoUrl = new URL(logoSrc, urlStr).href;
        } catch {
          signals.logoUrl = logoSrc;
        }
      } else if (ogImage) {
        signals.logoUrl = ogImage;
      }
    }

    if (favicon) {
      try {
        signals.favicon = new URL(favicon, urlStr).href;
      } catch {
        signals.favicon = favicon;
      }
    }

    if (h1Block) {
      signals.h1Text = stripTags(h1Block.inner).replace(/\s+/g, ' ').trim();
    }

    // Primary color detection from CSS vars
    const styleBlock = scanTagBlocks(html, new Set(['style']), 1)[0];
    if (styleBlock) {
      const css = styleBlock.inner;
      const colorMatch = css.match(/--(?:primary|brand|accent|main)[^:]*:\s*(#[A-Fa-f0-9]{3,8})/i) ||
                         css.match(/background-color:\s*(#[A-Fa-f0-9]{3,8})/i);
      if (colorMatch) signals.primaryColor = colorMatch[1];
    }
    if (!signals.primaryColor && themeColor) {
      signals.primaryColor = themeColor;
    }

    // CTA texts
    const ctas: string[] = [];
    for (const block of scanTagBlocks(html, new Set(['button', 'a']))) {
      if (ctas.length >= 5) break;
      const text = stripTags(block.inner).trim();
      if (text.length > 2 && text.length < 60) {
        ctas.push(text);
      }
    }
    if (ctas.length > 0) signals.ctaTexts = ctas;

    return signals;
  }

  private static isPrivateIp(ip: string): boolean {
    return isPrivateIpAddress(ip);
  }

  private static allowPrivateFromEnv(): boolean {
    return process.env.NODE_ENV === 'development'
      || process.env.ALLOW_LOCALHOST_CRAWL === 'true';
  }

  /** Literal check (no DNS): scheme, credentials, standard port, host. */
  private static isPrivateUrl(urlStr: string): boolean {
    try {
      const url = new URL(urlStr);
      if (!WebsiteCrawler.SCHEME_ALLOW.has(url.protocol)) return true;
      if (url.username || url.password) return true;
      if (WebsiteCrawler.allowPrivateFromEnv()) return false;
      if (!isAllowedUrlPort(url)) return true;
      return isPrivateHostname(url.hostname);
    } catch {
      return true;
    }
  }

  /** Full check incl. DNS answers (every answer must be public).
   *  Returns the validated address set (ops 1353) so the pinned
   *  fetch threads it instead of resolving the host again per hop;
   *  null when blocked. */
  private async validateUrlPublic(urlStr: string): Promise<ResolvedPublicUrl | null> {
    try {
      return await resolvePublicUrlGuard(urlStr, {
        allowPrivateHosts: this.activeOptions.allowPrivateHosts
          || WebsiteCrawler.allowPrivateFromEnv(),
        lookupImpl: this.activeOptions.dnsLookupImpl,
      });
    } catch {
      return null;
    }
  }

  private isHostCircuitOpen(hostname: string): boolean {
    const openAt = this.hostCircuitOpen.get(hostname);
    if (!openAt) return false;
    if (Date.now() - openAt > WebsiteCrawler.CIRCUIT_BREAKER_TIMEOUT_MS) {
      this.hostCircuitOpen.delete(hostname);
      this.hostFailures.delete(hostname);
      return false;
    }
    return true;
  }

  private recordHostFailure(hostname: string): void {
    const count = (this.hostFailures.get(hostname) || 0) + 1;
    this.hostFailures.set(hostname, count);
    if (count >= WebsiteCrawler.CIRCUIT_BREAKER_THRESHOLD) {
      this.hostCircuitOpen.set(hostname, Date.now());
    }
  }

  private resetHostFailure(hostname: string): void {
    this.hostFailures.set(hostname, 0);
  }

  private nextFetchSlotByHost = new Map<string, number>();
  // Slot spacing between fetch starts per host. Kept well under typical
  // page latency so bounded parallel fetch actually overlaps, while still
  // avoiding a same-host burst.
  private async rateLimit(hostname: string, hostDelay = 15): Promise<void> {
    const now = Date.now();
    const slot = Math.max(now, this.nextFetchSlotByHost.get(hostname) || 0);
    this.nextFetchSlotByHost.set(hostname, slot + hostDelay);
    const wait = slot - now;
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
  }

  private requestHeaders(acceptJson = false): Record<string, string> {
    const { locale, currency } = this.activeOptions;
    const headers: Record<string, string> = {
      'User-Agent': 'BurFlowBot/1.0 (+https://burflow.com/bot)',
      'Accept': acceptJson
        ? 'application/json'
        : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Encoding': 'gzip, br',
      // Tenant locale so prices/content render for their market.
      'Accept-Language': locale ? `${locale},en;q=0.5` : 'en-US,en;q=0.5',
    };
    if (currency) {
      // Shopify-style storefront currency selection.
      headers['Cookie'] = `cart_currency=${currency}; localization=${currency}`;
    }
    return headers;
  }

  private async fetchWithLimits(urlStr: string, opts?: { acceptJson?: boolean }): Promise<{ ok: boolean; status: number; contentType: string; body: string; redirected: boolean } | null> {
    let redirected = false;
    let currentUrl = urlStr;
    let redirectCount = 0;

    for (let hop = 0; hop <= WebsiteCrawler.MAX_REDIRECTS; hop++) {
      let parsedUrl: URL;
      try { parsedUrl = new URL(currentUrl); } catch { return null; }
      const hostname = parsedUrl.hostname;

      if (this.isHostCircuitOpen(hostname)) return null;
      // Full SSRF validation of THIS hop (scheme/port/credentials/host
      // literal + every DNS answer public) before connecting.
      const resolved = await this.validateUrlPublic(currentUrl);
      if (!resolved) return null;

      await this.rateLimit(hostname);
      if (this.activeOptions.signal?.aborted) return null;

      const controller = new AbortController();
      // Caller cancellation (job timeout/shutdown) aborts the fetch
      // immediately instead of letting it run to its own deadline.
      const callerSignal = this.activeOptions.signal;
      const onCallerAbort = () => controller.abort();
      callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
      // Total deadline covers headers AND body. Previously the timer
      // was cleared as soon as headers arrived, so a slow-drip body
      // (1 byte/8s) hung the crawl worker indefinitely.
      const totalTimer = setTimeout(
        () => controller.abort(),
        this.activeOptions.perPageTimeoutMs ?? WebsiteCrawler.TOTAL_TIMEOUT_MS,
      );
      const fetchImpl = this.activeOptions.fetchImpl;

      try {
        const init: RequestInit = {
          signal: controller.signal,
          redirect: 'manual',
          headers: this.requestHeaders(opts?.acceptJson),
        };
        // Pinned to the guard-validated addresses by default (no
        // DNS-rebinding window); injected fetchImpl is a test seam.
        const response = fetchImpl
          ? await fetchImpl(currentUrl, init)
          : await fetchPublicUrl(currentUrl, init, {
            allowPrivateHosts: this.activeOptions.allowPrivateHosts
              || WebsiteCrawler.allowPrivateFromEnv(),
            lookupImpl: this.activeOptions.dnsLookupImpl,
            resolved,
          });

        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get('location');
          try { await (response as any).body?.cancel?.(); } catch { /* best effort */ }
          if (!location) break;
          let target: URL;
          try {
            target = new URL(location, currentUrl);
          } catch { break; }
          // Cross-origin/downgrade redirect: foreign content must not
          // enter the tenant KB as this site's page (security3).
          let initial: URL;
          try { initial = new URL(urlStr); } catch { break; }
          if (!isAllowedRedirectTarget(initial, target)) return null;
          if (target.href.length > CRAWLER_MAX_URL_CHARS) return null;
          currentUrl = target.href;
          // Next loop iteration re-validates the redirect target.
          redirected = true;
          redirectCount++;
          continue;
        }

        const contentType = (response.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
        const ALLOWED_TYPES = ['text/html', 'application/xhtml+xml', 'text/plain', 'application/xml', 'text/xml', ...(opts?.acceptJson ? ['application/json'] : [])];
        const isAllowed = ALLOWED_TYPES.some(t => contentType.includes(t));

        const reader = response.body?.getReader?.();
        if (!reader) {
          // Test doubles only — the pinned fetch always streams. Race
          // the abort signal so a hung text() cannot outlive the deadline.
          const body = await Promise.race([
            response.text(),
            new Promise<string>((_resolve, reject) => {
              controller.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            }),
          ]);
          return {
            ok: response.ok, status: response.status, contentType,
            body: body.slice(0, WebsiteCrawler.MAX_RESPONSE_BYTES), redirected,
          };
        }
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        const firstByteTimer = setTimeout(() => controller.abort(), WebsiteCrawler.FIRST_BYTE_TIMEOUT_MS);
        let firstByteReceived = false;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            if (!firstByteReceived) { firstByteReceived = true; clearTimeout(firstByteTimer); }
            // Slice before retaining: one huge (decompressed) chunk
            // must not blow past the cap in memory.
            const room = WebsiteCrawler.MAX_RESPONSE_BYTES - totalBytes;
            chunks.push(value.length > room ? value.subarray(0, room) : value);
            totalBytes += value.length;
            if (totalBytes >= WebsiteCrawler.MAX_RESPONSE_BYTES) {
              try { await reader.cancel(); } catch { /* already closed */ }
              break;
            }
          }
        } catch {} finally { clearTimeout(firstByteTimer); }

        const body = new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
        if (!isAllowed && contentType) {
          const sniff = body.slice(0, 1024).trim();
          const looksLikeMarkup = /^<(!doctype|html|\/html|\?xml)/i.test(sniff);
          if (!looksLikeMarkup) return null;
        }
        return { ok: response.ok, status: response.status, contentType, body, redirected };
      } catch {
        // A caller abort is not the host's fault — don't trip its
        // circuit breaker for our own timeout/shutdown.
        if (!callerSignal?.aborted) this.recordHostFailure(hostname);
        return null;
      } finally {
        clearTimeout(totalTimer);
        callerSignal?.removeEventListener('abort', onCallerAbort);
      }
    }
    return null;
  }

  private async checkRobotsTxt(origin: string): Promise<RobotsRules> {
    const cached = this.robotsCache.get(origin);
    if (cached && Date.now() - cached.fetchedAt < 3600000) return cached.rules;

    const rules: RobotsRules = { disallowAll: false, rules: [], sitemaps: [] };
    try {
      const robotsUrl = `${origin}/robots.txt`;
      const resp = await this.fetchWithLimits(robotsUrl);
      if (!resp || !resp.ok) { this.robotsCache.set(origin, { rules, fetchedAt: Date.now() }); return rules; }
      this.parseRobotsTxt(resp.body, rules);
    } catch {}
    this.robotsCache.set(origin, { rules, fetchedAt: Date.now() });
    return rules;
  }

  private parseRobotsTxt(text: string, rules: RobotsRules): void {
    const lines = text.split('\n').map(l => l.replace(/\r$/, '').trim());
    let currentAgents: string[] = [];
    const rawDirectives: Array<{ agent: string; directive: string; value: string }> = [];

    for (const line of lines) {
      if (line.startsWith('#') || !line) continue;
      const colonIdx = line.indexOf(':');
      if (colonIdx < 0) continue;
      const key = line.slice(0, colonIdx).trim().toLowerCase();
      const val = line.slice(colonIdx + 1).trim();
      // Ops 1753: `Sitemap:` is group-independent (it may precede
      // any user-agent group) and is the standard discovery
      // mechanism — collect it instead of discarding it with the
      // per-agent directives. Bounded; same-site filtering happens
      // where the declarations are consumed.
      if (key === 'sitemap') {
        const declared = val.split(/\s+/)[0];
        if (declared && declared.length <= CRAWLER_MAX_URL_CHARS
          && rules.sitemaps.length < 16 && !rules.sitemaps.includes(declared)) {
          rules.sitemaps.push(declared);
        }
      }
      else if (key === 'user-agent') { currentAgents = [val]; }
      else { for (const agent of currentAgents) { rawDirectives.push({ agent, directive: key, value: val }); } }
    }

    for (const d of rawDirectives) {
      if (d.agent !== '*' && !d.agent.toLowerCase().includes('burflow')) continue;
      if (d.directive === 'disallow' && d.value) {
        rules.rules.push({ path: d.value, allow: false });
      } else if (d.directive === 'allow' && d.value) {
        rules.rules.push({ path: d.value, allow: true });
      } else if (d.directive === 'disallow' && !d.value) {
        rules.rules.push({ path: '/', allow: true });
      }
    }

    const disallowRoot = rules.rules.find(r => !r.allow && (r.path === '/' || r.path === ''));
    const allowRoot = rules.rules.find(r => r.allow && r.path === '/');
    if (disallowRoot && !allowRoot) {
      const hasAnyAllow = rules.rules.some(r => r.allow && r.path.length > 1);
      if (!hasAnyAllow) rules.disallowAll = true;
    }
  }

  private isAllowedByRobots(urlStr: string, rules: RobotsRules): boolean {
    if (rules.disallowAll) return false;
    try {
      const path = new URL(urlStr).pathname;
      let bestMatch: { length: number; allow: boolean } | null = null;
      for (const rule of rules.rules) {
        if (rule.path === '/') continue;
        const escaped = rule.path.replace(/([.+?^${}()|[\]\\])/g, '\\$1');
        const pattern = escaped.replace(/\*/g, '.*').replace(/\$/g, '');
        const re = new RegExp(`^${pattern}`);
        if (re.test(path)) {
          if (!bestMatch || rule.path.length > bestMatch.length) {
            bestMatch = { length: rule.path.length, allow: rule.allow };
          }
        }
      }
      return bestMatch ? bestMatch.allow : true;
    } catch {
      return true;
    }
  }

  private scoreUrl(urlStr: string, inSitemap: boolean, inNav: boolean): number {
    let score = 0;
    try {
      const path = new URL(urlStr).pathname.toLowerCase();
      if (/\/products?\//.test(path)) score += 18;
      else if (/\/(collections?|categor(y|ies)|shop|store)\//.test(path)) score += 14;
      if (/(pricing|plans|services|products|about|faq|contact|how-it-works|solutions|docs|features)/.test(path)) score += 10;
      if (/(blog|news|press|events|author|tag|category|archive|page\/\d)/.test(path)) score -= 5;
      if (/\?.*=/.test(urlStr)) score -= 4;
      if (/\/page\/\d+/.test(path)) score -= 8;
      if (/\/20\d\d\/\d\d/.test(path)) score -= 3;
      const segments = path.split('/').filter(Boolean);
      if (segments.length <= 2) score += 2;
      if (inSitemap) score += 4;
      if (inNav) score += 4;
      const depth = segments.length;
      if (depth <= 1) score += 6;
      else if (depth <= 2) score += 3;
    } catch {}
    return score;
  }

  async crawl(url: string, tenantId: string, options?: CrawlOptions): Promise<ParsedDocument[]> {
    const maxPages = Math.min(Math.max(options?.maxPages ?? 50, 1), 200);
    // Honour the caller's depth (signup jobs pass 2) instead of crawling
    // to a hardcoded depth 8 and burning the whole page budget deep in
    // the site.
    const maxDepth = Math.min(Math.max(options?.maxDepth ?? 2, 0), 10);
    const respectRobots = options?.respectRobotsTxt ?? true;
    const useSitemap = options?.useSitemap ?? true;
    const onProgress = options?.onProgress;
    const concurrency = Math.min(Math.max(options?.concurrency ?? 4, 1), 8);
    const wallClockStart = Date.now();
    const WALL_CLOCK_BUDGET_MS = options?.wallClockBudgetMs ?? 120000;
    const maxTotalTextChars = options?.maxTotalTextChars ?? CRAWLER_MAX_TOTAL_TEXT_CHARS;
    let totalTextChars = 0;
    let budgetTruncated = false;
    this.activeOptions = options || {};
    const throwIfAborted = () => {
      if (options?.signal?.aborted) throw new Error('Crawl aborted by caller');
    };
    throwIfAborted();

    try {
      if (!options?.allowPrivateHosts && WebsiteCrawler.isPrivateUrl(url)) {
        throw new Error('URL points to a private/internal network address');
      }

      const initialParsed = new URL(url);
      const targetDomain = initialParsed.hostname;
      const origin = `${initialParsed.protocol}//${initialParsed.host}`;

      if (!(await this.validateUrlPublic(url))) {
        throw new Error('DNS resolution failed or resolved to a private IP');
      }

      let robotsRules: RobotsRules = { disallowAll: false, rules: [], sitemaps: [] };
      // Ops 1753: robots.txt is also the sitemap discovery channel,
      // so read it for declarations even when its rules are not
      // being respected (rule checks stay gated on respectRobots).
      if (respectRobots || useSitemap) {
        robotsRules = await this.checkRobotsTxt(origin);
      }

      // Sitemap discovery is capped and prioritised: product/collection
      // URLs first, and sitemap entries may fill at most ~3/4 of the page
      // budget so the homepage and its linked pages always get crawled.
      const sitemapUrls = new Set<string>();
      if (useSitemap && maxDepth > 0) {
        const budget = { remaining: 1000, childSitemapsLeft: 12 };
        const found: string[] = [];
        // Ops 1753: declared sitemaps are authoritative — every
        // same-site one is read (each may list pages the others do
        // not); the fixed paths are fallback only. A foreign
        // declaration is never fetched (a robots.txt must not make
        // BurFlow GET third-party URLs, same rule as child
        // sitemaps); a stale http:// declaration on an https site
        // reads its https twin.
        const declared: string[] = [];
        for (const raw of robotsRules.sitemaps) {
          let parsed: URL;
          try {
            parsed = new URL(raw, origin);
          } catch { continue; }
          parsed.hash = '';
          parsed.username = '';
          parsed.password = '';
          const hostKey = (h: string) => h.toLowerCase().replace(/^www\./, '');
          if (initialParsed.protocol === 'https:' && parsed.protocol === 'http:'
            && !parsed.port && hostKey(parsed.hostname) === hostKey(targetDomain)) {
            parsed.protocol = 'https:';
          }
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
          if (initialParsed.protocol === 'https:' && parsed.protocol !== 'https:') continue;
          if (parsed.port !== initialParsed.port) continue;
          if (hostKey(parsed.hostname) !== hostKey(targetDomain)) continue;
          const href = parsed.toString();
          if (href.length > CRAWLER_MAX_URL_CHARS || declared.includes(href)) continue;
          if (declared.length >= 8) break;
          declared.push(href);
        }
        const candidates: Array<{ url: string; declared: boolean }> = [
          ...declared.map((url) => ({ url, declared: true })),
          ...['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml']
            .map((path) => `${origin}${path}`)
            .filter((url) => !declared.includes(url))
            .map((url) => ({ url, declared: false })),
        ];
        for (const candidate of candidates) {
          if (!candidate.declared && found.length > 0) break;
          if (budget.remaining <= 0) break;
          found.push(...await parseSitemapUrl(
            candidate.url, 0, budget,
            options?.fetchImpl,
            this.requestHeaders(),
            options?.allowPrivateHosts ?? false,
            undefined,
            options?.dnsLookupImpl,
          ));
        }
        const sameHost = found.filter((u) => {
          try {
            const host = new URL(u).hostname;
            return host === targetDomain || host.endsWith('.' + targetDomain);
          } catch { return false; }
        });
        sameHost.sort((a, b) => this.scoreUrl(b, true, false) - this.scoreUrl(a, true, false));
        const sitemapCap = Math.max(5, Math.ceil(maxPages * 0.75));
        for (const u of sameHost.slice(0, sitemapCap)) sitemapUrls.add(u);
      }

      const visited = new Set<string>();
      // P1-2: bounded queue/seen — a link-farm site cannot grow them
      // without limit while only maxPages will ever be fetched.
      const visitedCap = Math.max(50, Math.min(1_000, maxPages * 5));
      const results: ParsedDocument[] = [];
      const queue = PriorityQueue<{ url: string; depth: number; score: number }>((a, b) => b.score - a.score);
      const parser = new HtmlParser();
      const enqueue = (itemUrl: string, depth: number, score: number) => {
        if (itemUrl.length > CRAWLER_MAX_URL_CHARS) return;
        const key = normalizeUrl(itemUrl);
        if (visited.has(key) || visited.size >= visitedCap) return;
        visited.add(key);
        queue.push({ url: itemUrl, depth, score });
      };

      // The homepage is always queued first — previously a sitemap
      // replaced it entirely, so brand/home content was never indexed.
      enqueue(url, 0, 1000);
      for (const su of sitemapUrls) {
        enqueue(su, 1, this.scoreUrl(su, true, false));
      }

      const processItem = async (item: { url: string; depth: number; score: number }): Promise<ParsedDocument | undefined> => {
        if (!options?.allowPrivateHosts && WebsiteCrawler.isPrivateUrl(item.url)) return;
        try {
          const parsedUrl = new URL(item.url);
          if (this.isHostCircuitOpen(parsedUrl.hostname)) return;
        } catch { return; }
        if (respectRobots && !this.isAllowedByRobots(item.url, robotsRules)) return;

        const result = await this.fetchWithLimits(item.url);
        if (!result || !result.ok) {
          try { this.recordHostFailure(new URL(item.url).hostname); } catch {}
          return;
        }
        try { this.resetHostFailure(new URL(item.url).hostname); } catch {}

        const titleBlock = scanTagBlocks(result.body, new Set(['title']), 1)[0];
        const title = titleBlock && !titleBlock.inner.includes('<') ? titleBlock.inner.trim() : '';
        if (isChallengeOrBlocked(result.body, title)) return;
        if (result.status === 403 || result.status === 503) return;

        const doc = await parser.parse(result.body, item.url, tenantId, {
          sourceUrl: item.url, crawlDepth: item.depth,
          fetchedAt: new Date().toISOString(), redirected: result.redirected,
        });

        const quality = contentQualityScore(doc.content, result.body);
        if (quality.score === 0) return;

        const contentHash = createHash('sha256').update(doc.content.toLowerCase().slice(0, 4096)).digest('hex');
        if (this.contentHashes.has(contentHash)) return;
        this.contentHashes.add(contentHash);

        if (item.depth === 0 || (results.length === 0 && !this._brandSignals)) {
          this._brandSignals = this.extractBrandSignals(result.body, item.url);
          doc.metadata = { ...doc.metadata, brandSignals: this._brandSignals };
        }

        if (item.depth < maxDepth) {
          const links = this.extractLinks(result.body, item.url);
          const navLinks = this.extractNavLinks(result.body, item.url);
          for (const link of links) {
            try {
              const linkHost = new URL(link).hostname;
              if (linkHost !== targetDomain && !linkHost.endsWith('.' + targetDomain)) continue;
            } catch { continue; }
            if (this.isHostCircuitOpen(new URL(link).hostname)) continue;
            if (respectRobots && !this.isAllowedByRobots(link, robotsRules)) continue;
            const score = this.scoreUrl(link, sitemapUrls.has(link), navLinks.has(new URL(link).pathname));
            enqueue(link, item.depth + 1, score);
          }
        }
        return doc;
      };

      // Parallel fetch with bounded concurrency; each page fetch has its
      // own timeout (perPageTimeoutMs) inside fetchWithLimits.
      while (queue.size() > 0 && results.length < maxPages) {
        throwIfAborted();
        if (Date.now() - wallClockStart > WALL_CLOCK_BUDGET_MS) break;
        const batch: Array<{ url: string; depth: number; score: number }> = [];
        while (batch.length < concurrency && queue.size() > 0
          && results.length + batch.length < maxPages + concurrency) {
          const item = queue.pop();
          if (!item) break;
          batch.push(item);
        }
        if (batch.length === 0) break;
        // Append in batch (priority/pop) order, not fetch-completion
        // order, so the homepage (score 1000) stays results[0] and
        // slice(0, maxPages) drops the lowest-priority pages instead
        // of whichever page happened to finish last.
        const batchDocs = await Promise.all(
          batch.map((item) => processItem(item).catch(() => undefined)),
        );
        for (const doc of batchDocs) {
          if (!doc) continue;
          const room = maxTotalTextChars - totalTextChars;
          if (room <= 0) { budgetTruncated = true; continue; }
          if (doc.content.length > room) {
            doc.content = doc.content.slice(0, room);
            budgetTruncated = true;
          }
          totalTextChars += doc.content.length;
          results.push(doc);
          if (onProgress) onProgress(results.length, queue.size());
        }
        if (budgetTruncated) break;
      }
      if (budgetTruncated) {
        options?.onWarning?.(
          `Crawl stopped at its text budget (${maxTotalTextChars} characters) after ${results.length} page(s); ` +
          'the rest of the site was not read this crawl.',
        );
      } else if (queue.size() > 0 && results.length < maxPages
        && Date.now() - wallClockStart > WALL_CLOCK_BUDGET_MS) {
        options?.onWarning?.(
          `Crawl stopped at its ${Math.round(WALL_CLOCK_BUDGET_MS / 1000)}s time budget after ${results.length} page(s); ` +
          'the rest of the site was not read this crawl.',
        );
      }
      throwIfAborted();
      const pages = results.slice(0, maxPages);

      // Shopify-style product feed: labelled product records with exact
      // prices/variants/availability, in addition to crawled pages.
      if ((options?.includeProductFeed ?? true) && pages.length > 0
        && Date.now() - wallClockStart <= WALL_CLOCK_BUDGET_MS) {
        try {
          const feed = await this.fetchWithLimits(`${origin}/products.json?limit=250`, { acceptJson: true });
          if (feed?.ok && feed.body.trim().startsWith('{')) {
            const allRecords = formatShopifyProducts(
              JSON.parse(feed.body), origin, options?.currency,
            );
            const records = allRecords.slice(0, PRODUCT_FEED_CAP);
            if (allRecords.length > records.length) {
              options?.onWarning?.(
                `Product feed truncated: indexed the first ${records.length} of ${allRecords.length} products ` +
                `from /products.json; ${allRecords.length - records.length} product(s) were not indexed.` +
                (allRecords.length >= 250
                  ? ' The feed page was full (250), so more products may exist beyond it.'
                  : ''),
              );
            }
            for (const record of records) {
              pages.push({
                documentId: `${tenantId}_product_${createHash('sha256').update(record.url).digest('hex').slice(0, 12)}`,
                tenantId,
                sourceType: 'url',
                originalName: record.url,
                title: record.title,
                content: record.content,
                metadata: {
                  sourceUrl: record.url,
                  kind: 'product-record',
                  fetchedAt: new Date().toISOString(),
                },
                contentHash: createHash('sha256').update(record.content).digest('hex'),
                headings: [],
                lists: [],
                tables: [],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              } as ParsedDocument);
            }
            if (records.length > 0 && onProgress) onProgress(pages.length, 0);
          }
        } catch { /* not a Shopify storefront — pages already crawled */ }
      }

      throwIfAborted();
      return pages;
    } finally {
      this.activeOptions = {};
    }
  }

  private extractLinks(html: string, baseUrl: string): string[] {
    const docBase = documentBaseUrl(html, baseUrl);
    const links: string[] = [];
    const seenLinks = new Set<string>();
    for (const tag of scanOpeningTags(html, 'a')) {
      if (links.length >= CRAWLER_MAX_LINKS_PER_PAGE) break;
      const hrefValue = hrefAttrValue(tag.attrs);
      if (!hrefValue) continue;
      const href = hrefValue.replace(/&amp;/gi, '&');
      if (/^(mailto:|tel:|javascript:|#)/.test(href)) continue;
      if (/\.(pdf|zip|png|jpg|jpeg|gif|svg|ico|css|js|woff|woff2|ttf|eot)$/i.test(href)) continue;
      try {
        const absolute = new URL(href, docBase).href;
        if (absolute.length > CRAWLER_MAX_URL_CHARS) continue;
        if (absolute.startsWith('http') && !seenLinks.has(absolute)) {
          seenLinks.add(absolute);
          links.push(absolute);
        }
      } catch {}
    }
    return links;
  }

  private extractNavLinks(html: string, baseUrl: string): Set<string> {
    const docBase = documentBaseUrl(html, baseUrl);
    const navLinks = new Set<string>();
    for (const block of scanTagBlocks(html, new Set(['nav', 'header']))) {
      for (const tag of scanOpeningTags(block.inner, 'a')) {
        if (navLinks.size >= CRAWLER_MAX_LINKS_PER_PAGE) break;
        const hrefValue = hrefAttrValue(tag.attrs);
        if (!hrefValue) continue;
        try {
          const path = new URL(hrefValue.replace(/&amp;/gi, '&'), docBase).pathname;
          if (path.length > CRAWLER_MAX_URL_CHARS) continue;
          navLinks.add(path);
        } catch {}
      }
    }
    return navLinks;
  }
}

interface RobotsRules {
  disallowAll: boolean;
  rules: Array<{ path: string; allow: boolean }>;
  /** Ops 1753: robots.txt `Sitemap:` declarations (group-independent). */
  sitemaps: string[];
}

type PriorityQueue<T> = {
  push(item: T): void;
  pop(): T | undefined;
  size(): number;
};

function PriorityQueue<T>(comparator: (a: T, b: T) => number): PriorityQueue<T> {
  // Real binary heap (P1-2): push/pop are O(log n); the old version
  // re-sorted the whole array on every push and shift()ed on pop.
  const heap: T[] = [];
  const push = (item: T) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (comparator(heap[i], heap[parent]) >= 0) break;
      [heap[i], heap[parent]] = [heap[parent], heap[i]];
      i = parent;
    }
  };
  const pop = (): T | undefined => {
    if (heap.length === 0) return undefined;
    const top = heap[0];
    const last = heap.pop() as T;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        const right = left + 1;
        let best = i;
        if (left < heap.length && comparator(heap[left], heap[best]) < 0) best = left;
        if (right < heap.length && comparator(heap[right], heap[best]) < 0) best = right;
        if (best === i) break;
        [heap[i], heap[best]] = [heap[best], heap[i]];
        i = best;
      }
    }
    return top;
  };
  const size = () => heap.length;
  return { push, pop, size };
}
