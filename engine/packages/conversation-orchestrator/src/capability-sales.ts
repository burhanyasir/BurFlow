import { filterToolPageKnowledge } from './tool-chunks';
import { kbLines } from './advanced-sales';
import { currencySymbolForToken } from '@conversation-engine/core-types';

/**
 * Typed capability records + sales-flow answers for SaaS tenants
 * (patch spec P-1/P-3/P-4/P-5, 2026-12-18).
 *
 * Live audit: capability questions on the homepage tenant got generic
 * declines (analytics, handoff, API, comparison, plan-fit) or specific
 * declines on answerable facts (seats), a WhatsApp channel question was
 * misrouted to contact-details, the plan-fit moment dumped a price
 * list, and a price objection was answered with a discount decline.
 *
 * Nothing here is baked in: plan records are parsed from THIS tenant's
 * own knowledge (the full dump, not just ranked chunks — the seats
 * answer existed in the dump but lost a length heuristic against the
 * ranked-chunk decline), and every capability clause is evidence-gated
 * on the tenant knowledge stating it. Unlisted sub-parts (extra-seat
 * price, multi-website-per-account rule) stay specific honest declines
 * until the owner publishes them. Demo/mock numbers that are not part
 * of a priced plan record (e.g. an industries mock "25 seats / $12")
 * never enter the plan table, so they can never be quoted.
 */

export type CapabilityLanguage = 'en' | 'roman-urdu' | 'urdu' | 'arabic' | 'hindi';

export interface PlanRecord {
  name: string;
  monthly: number;
  yearly?: number;
  conversations?: number;
  teamMembers?: number;
  knowledgeBases?: number;
  documents?: number;
  advancedAnalytics: boolean;
  analytics: boolean;
  oneSiteNote: boolean;
}

const PLAN_NAMES = 'Free|Starter|Basic|Essential|Pro|Professional|Advanced|Growth|Team|Business|Plus|Premium|Scale|Enterprise';

const num = (raw: string): number => Number(raw.replace(/,/g, ''));
const fmtNum = (n: number): string => n.toLocaleString('en-US');
const fmtMoney = (n: number): string => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

function canonicalPlanName(name: string): string {
  return name.toLowerCase() === 'professional'
    ? 'Pro'
    : name[0].toUpperCase() + name.slice(1).toLowerCase();
}

/**
 * Plan records parsed from the tenant's own pricing knowledge.
 * A record starts at a "Name $X/month" anchor; attributes are read
 * only from that plan's segment (up to the next plan anchor or chunk
 * label), so a neighbouring plan's limits never bleed across.
 */
export function parsePlanTable(knowledge: string): PlanRecord[] {
  const kb = filterToolPageKnowledge(knowledge || '', 'pricing plans capability');
  const anchorRe = new RegExp(
    `\\b(${PLAN_NAMES})\\b(?:\\s+plan)?\\s*[:\\-–]?\\s*\\$\\s?(\\d+(?:\\.\\d{1,2})?)\\s*(?:\\/\\s*(mo|month|year|yr|annually))?`,
    'gi',
  );
  const anchors: Array<{ name: string; amount: number; period?: string; start: number; end: number }> = [];
  for (const m of kb.matchAll(anchorRe)) {
    anchors.push({
      name: canonicalPlanName(m[1]),
      amount: Number(m[2]),
      period: m[3]?.toLowerCase(),
      start: m.index ?? 0,
      end: (m.index ?? 0) + m[0].length,
    });
  }
  const byName = new Map<string, PlanRecord>();
  const richness = (p: PlanRecord) =>
    [p.conversations, p.teamMembers, p.knowledgeBases, p.documents, p.yearly]
      .filter((v) => v !== undefined).length;
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    let segment = kb.slice(a.end, anchors[i + 1]?.start ?? a.end + 700);
    const chunkBreak = segment.search(/\n\s*\[[^\]]{1,80}\]/);
    if (chunkBreak >= 0) segment = segment.slice(0, chunkBreak);
    // Cut at any other plan's name: the last plan's segment runs
    // into the next attribute list ("Advanced $99/month.
    // Conversations per month: Free plan 100..." gave Advanced
    // Free's 100, brain30) — a neighbour's limit never bleeds.
    for (const other of anchors) {
      if (other.name === a.name) continue;
      const at = segment.search(new RegExp(`\\b${other.name}\\b`, 'i'));
      if (at >= 0) segment = segment.slice(0, at);
    }
    segment = segment.slice(0, 700);
    const yearlyAnchor = a.period && /year|yr|annually/.test(a.period);
    const yearlyInSegment = segment.match(
      /\$\s?(\d[\d,]*(?:\.\d{1,2})?)\s*(?:\/\s*(?:year|yr|annually)|per year|yearly|annual(?:ly)?\b)/i,
    ) || segment.match(/\b(?:yearly|annual(?:ly)?|per year)\b[^$\n]{0,24}\$\s?(\d[\d,]*(?:\.\d{1,2})?)/i);
    const rec: PlanRecord = {
      name: a.name,
      monthly: yearlyAnchor ? Number.NaN : a.amount,
      yearly: yearlyAnchor ? a.amount
        : yearlyInSegment ? num(yearlyInSegment[1]) : undefined,
      conversations: (() => {
        const m = segment.match(/(\d[\d,]*)\s*(?:conversations?|chats?)\b/i);
        return m ? num(m[1]) : undefined;
      })(),
      teamMembers: (() => {
        const m = segment.match(/(\d[\d,]*)\s*(?:team members?|seats?|users?)\b/i);
        return m ? num(m[1]) : undefined;
      })(),
      knowledgeBases: (() => {
        const m = segment.match(/(\d[\d,]*)\s*knowledge bases?\b/i);
        return m ? num(m[1]) : undefined;
      })(),
      documents: (() => {
        const m = segment.match(/(\d[\d,]*)\s*documents?\b/i);
        return m ? num(m[1]) : undefined;
      })(),
      advancedAnalytics: /\badvanced analytics\b/i.test(segment),
      analytics: /\banalytics\b/i.test(segment),
      oneSiteNote: /\bone site\b/i.test(segment),
    };
    const existing = byName.get(rec.name);
    if (!existing) { byName.set(rec.name, rec); continue; }
    // Merge duplicate anchors (monthly + yearly listings of one plan);
    // the richer record wins attribute conflicts, never a later stray.
    const merged: PlanRecord = { ...existing };
    if (Number.isNaN(merged.monthly) && !Number.isNaN(rec.monthly)) merged.monthly = rec.monthly;
    if (merged.yearly === undefined) merged.yearly = rec.yearly;
    if (richness(rec) > richness(existing)) {
      for (const k of ['conversations', 'teamMembers', 'knowledgeBases', 'documents'] as const) {
        if (rec[k] !== undefined) merged[k] = rec[k];
      }
      merged.advancedAnalytics = merged.advancedAnalytics || rec.advancedAnalytics;
      merged.analytics = merged.analytics || rec.analytics;
      merged.oneSiteNote = merged.oneSiteNote || rec.oneSiteNote;
    }
    byName.set(rec.name, merged);
  }
  // Explicit attribute lists ("Conversations per month: Free
  // plan 100 conversations/month, Starter plan 3,000...",
  // "Team members: ... Advanced plan 50 team members",
  // "Knowledge bases per plan: Free 1, Starter 5...") are the
  // tenant's own stated records — they override any segment
  // guess, so plan-fit arithmetic uses the listed figures.
  const explicit = (
    re: RegExp, key: 'conversations' | 'teamMembers' | 'knowledgeBases',
  ) => {
    for (const hit of kb.matchAll(re)) {
      const rec = byName.get(canonicalPlanName(hit[1]));
      if (rec) rec[key] = num(hit[2]);
    }
  };
  explicit(new RegExp(
    `\\b(${PLAN_NAMES})\\b(?:\\s+plan)?\\s+(\\d[\\d,]*)\\s+(?:conversations?|chats?)\\b`, 'gi'),
  'conversations');
  explicit(new RegExp(
    `\\b(${PLAN_NAMES})\\b(?:\\s+plan)?\\s+(\\d[\\d,]*)\\s+(?:team members?|seats?)\\b`, 'gi'),
  'teamMembers');
  // Brain1153: per-plan feature lists ("Starter features:
  // 3,000 conversations / mo, 50 documents, 5 knowledge
  // bases, 5 team members. Pro features: … 20 knowledge
  // bases, 20 team members") carry the limits the price
  // anchors never state — plan-fit read team as unlisted and
  // dropped the visitor's 15-person team facet. Each list is
  // bounded by the next plan's name, so limits never bleed.
  for (const hit of kb.matchAll(new RegExp(
    `\\b(${PLAN_NAMES})\\b\\s+(?:features|plan features)\\s*:\\s*([^.\\n]+)`, 'gi'))) {
    const rec = byName.get(canonicalPlanName(hit[1]));
    if (!rec) continue;
    const list = hit[2];
    const read = (re: RegExp) => {
      const mm = list.match(re);
      return mm ? num(mm[1]) : undefined;
    };
    rec.conversations = read(/(\d[\d,]*)\s*(?:conversations?|chats?)\b/i)
      ?? rec.conversations;
    rec.teamMembers = read(/(\d[\d,]*)\s*(?:team members?|seats?|users?)\b/i)
      ?? rec.teamMembers;
    rec.knowledgeBases = read(/(\d[\d,]*)\s*knowledge bases?\b/i)
      ?? rec.knowledgeBases;
    rec.documents = read(/(\d[\d,]*)\s*documents?\b/i)
      ?? rec.documents;
  }
  const kbList = kb.match(/knowledge bases per plan:([^.\n]+)/i)?.[1] || '';
  for (const hit of kbList.matchAll(new RegExp(`\\b(${PLAN_NAMES})\\s+(\\d[\\d,]*)`, 'gi'))) {
    const rec = byName.get(canonicalPlanName(hit[1]));
    if (rec) rec.knowledgeBases = num(hit[2]);
  }
  return [...byName.values()]
    .filter((p) => Number.isFinite(p.monthly))
    .sort((a, b) => a.monthly - b.monthly);
}

/** Extra-seat price only when listed inside a priced plan's own
 *  segment — a demo mock elsewhere in the KB is not a price list. */
function listedExtraSeatPrice(knowledge: string): string | null {
  const kb = filterToolPageKnowledge(knowledge || '', 'pricing plans capability');
  const anchorRe = new RegExp(`\\b(?:${PLAN_NAMES})\\b(?:\\s+plan)?\\s*[:\\-–]?\\s*\\$\\s?\\d`, 'gi');
  const starts = [...kb.matchAll(anchorRe)].map((m) => m.index ?? 0);
  for (let i = 0; i < starts.length; i++) {
    const segment = kb.slice(starts[i], starts[i + 1] ?? starts[i] + 700).slice(0, 700);
    const m = segment.match(/\b(?:extra|additional)\s+(?:seat|user|team member)\b[^.\n]{0,40}?\$\s?(\d+(?:\.\d{1,2})?)/i)
      || segment.match(/\$\s?(\d+(?:\.\d{1,2})?)\s*(?:per|\/)\s*(?:extra\s+)?(?:seat|user|team member)\b/i);
    if (m) return m[1];
  }
  return null;
}

const say = (language: CapabilityLanguage, en: string, ru: string): string =>
  language === 'roman-urdu' ? ru : en;

function planLabel(p: PlanRecord): string {
  return `${p.name} (${fmtMoney(p.monthly)}/mo)`;
}

/** P-4: smallest listed plan covering the stated volume/team. */
export function recommendPlanFit(
  plans: PlanRecord[],
  need: { conversations?: number; team?: number; visitors?: number },
  language: CapabilityLanguage = 'en',
): string | null {
  const conversations = need.conversations ?? need.visitors;
  if (conversations === undefined && need.team === undefined) return null;
  const usable = plans.filter((p) =>
    (conversations === undefined || p.conversations !== undefined)
    && (need.team === undefined || p.teamMembers !== undefined));
  if (usable.length === 0) return null;
  const covers = (p: PlanRecord) =>
    (conversations === undefined || (p.conversations ?? 0) >= conversations)
    && (need.team === undefined || (p.teamMembers ?? 0) >= need.team);
  const pick = usable.find(covers);
  const free = plans.find((p) => p.monthly === 0);
  if (!pick) {
    const top = usable[usable.length - 1];
    return say(language,
      `That is above the largest listed plan — ${planLabel(top)} covers ${top.conversations !== undefined ? `${fmtNum(top.conversations)} conversations/mo` : 'the top listed volume'}${top.teamMembers !== undefined ? ` and ${top.teamMembers} team members` : ''}. Share your email and the team can confirm the right setup for your volume.`,
      `Ye sab se bare listed plan se bhi zyada hai — ${planLabel(top)} ${top.conversations !== undefined ? `${fmtNum(top.conversations)} conversations/mo` : 'top listed volume'} cover karta hai${top.teamMembers !== undefined ? ` aur ${top.teamMembers} team members` : ''}. Email dein, team aap ke volume ke hisab se confirm kar degi.`);
  }
  const coversBits: string[] = [];
  if (conversations !== undefined && pick.conversations !== undefined) {
    coversBits.push(`${fmtNum(pick.conversations)} conversations/mo`);
  }
  if (need.team !== undefined && pick.teamMembers !== undefined) {
    coversBits.push(`${pick.teamMembers} team members`);
  }
  // Why the next-smaller listed plan fails (arithmetic only).
  const smaller = [...usable].reverse().find((p) => p.monthly < pick.monthly);
  let smallerBit = '';
  if (smaller && !covers(smaller)) {
    const fails: string[] = [];
    if (conversations !== undefined && smaller.conversations !== undefined
      && smaller.conversations < conversations) {
      fails.push(`caps at ${fmtNum(smaller.conversations)} conversations/mo`);
    }
    if (need.team !== undefined && smaller.teamMembers !== undefined
      && smaller.teamMembers < need.team) {
      fails.push(`allows ${smaller.teamMembers} team members`);
    }
    if (fails.length) {
      smallerBit = ` ${smaller.name} ${fails.join(' and ')}, so it would be too small.`;
    }
  }
  const visitorCaveat = need.conversations === undefined && need.visitors !== undefined
    ? ' Visitors are not the same as conversations — not every visitor chats — so this is sized on your visitor number as an upper guide.'
    : '';
  const freeBit = free && pick.monthly > 0
    ? ` You can also start on ${free.name} (${fmtMoney(0)}${free.conversations !== undefined ? `, ${fmtNum(free.conversations)} conversations/mo` : ''}) to try it first.`
    : '';
  return say(language,
    `For that volume, ${planLabel(pick)} is the fit: ${coversBits.join(' and ')} covers what you described.${smallerBit}${visitorCaveat}${freeBit} Want me to book a demo, or help you start free?`,
    `Is volume ke liye ${planLabel(pick)} fit hai: ${coversBits.join(' aur ')} aap ki zaroorat cover karta hai.${smallerBit}${visitorCaveat}${freeBit}`);
}

function parseVolumeNeed(message: string): { conversations?: number; team?: number; visitors?: number } {
  const m = (message || '').toLowerCase().replace(/,/g, '');
  const scaled = (raw: string, k?: string) => Number(raw) * (k ? 1000 : 1);
  const conv = m.match(/(\d+(?:\.\d+)?)\s*(k)?\s*(?:conversations?|chats?|messages?)\b/);
  const vis = m.match(/(\d+(?:\.\d+)?)\s*(k)?\s*(?:visitors?|visits?|traffic)\b/);
  const team = m.match(/\bteam of\s+(\d+)\b/)
    || m.match(/(\d+)\s*(?:team members?|seats?|users?|staff|people on (?:the|our|my) team)\b/)
    // Brain1153: "team 15 logon ki hai" / "15 logon ki team" /
    // "team mein 15 bande hain" — the logon/bandon forms and
    // the number-first shape never parsed, so the team facet
    // dropped from the constraint-fit answer.
    || m.match(/\bteam\b[^?]{0,20}\b(\d+)\s*(?:banday|bande|bandon|log|logon|members?|people|persons?)\b/)
    || m.match(/\b(\d+)\s*(?:banday|bande|bandon|log|logon|people|persons?)\b[^?]{0,16}\bteam\b/)
    || m.match(/\bteam\b[^?]{0,12}\b(\d+)\b/);
  return {
    conversations: conv ? scaled(conv[1], conv[2]) : undefined,
    visitors: vis ? scaled(vis[1], vis[2]) : undefined,
    // A four-figure "team" number is a volume figure the
    // loose team+number shape caught, never a headcount.
    team: team && Number(team[1]) <= 1000 ? Number(team[1]) : undefined,
  };
}

/**
 * P-1/P-3/P-4: deterministic capability answers for a SaaS tenant,
 * composed only from its own listed plan records and evidenced
 * capability statements. Returns null when the intent is not a
 * capability/plan-fit/channel ask or the knowledge does not evidence
 * the answer — the existing decline/grounded paths then decide.
 */
export function buildCapabilityAnswer(
  message: string,
  knowledge: string,
  language: CapabilityLanguage = 'en',
): string | null {
  const m = (message || '').toLowerCase();
  const kb = filterToolPageKnowledge(knowledge || '', message);
  const plans = parsePlanTable(knowledge || '');
  const hasPlans = plans.length >= 2;

  // Brain163 (live 00:53 PKT 2026-12-25): cart-abandon proactive
  // messaging capability ask ("visitors ko khud message kar sakta
  // hai jab wo cart chhor dein?") answered with a pricing dump;
  // the EN form generic-declined and the follow-up form affirmed
  // from a generic "follow-ups" feature line. A capability ask
  // answers capability from this tenant's own KB only: evidenced
  // only by a cart-abandon/recovery messaging line (generic
  // follow-ups never evidence it), otherwise honest not-listed
  // plus team/demo — never pricing.
  const cartAbandonAsk163 = !/\b(nahi chahiye|nahin chahiye|don't want|do not want|not interested)\b/.test(m)
    && ((/\bcart\b/.test(m)
        && /\b(abandon\w*|chhor\w*|chor\w*|leave|left|recover\w*|adhura|incomplete)\b/.test(m)
        && /\b(message|msg|follow[- ]?up|email|remind\w*|bhej\w*|khud|proactive\w*|sakta|sakti|can)\b/.test(m))
      || (/\b(proactive\w*|khud)\b/.test(m)
        && /\b(message|msg|follow[- ]?up|bhej\w*)\b/.test(m)
        && /\b(visitor\w*|cart|customer\w*|shop)\b/.test(m)));
  if (cartAbandonAsk163) {
    const evidence163 = kbLines(kb)
      .flatMap((line) => line.split(/(?<=[.!?])\s+/))
      .map((s) => s.replace(/^\s*\[[^\]]*\]\s*/, '').replace(/\s+/g, ' ').trim())
      .find((s) => s.length >= 20 && s.length <= 320
        && /\bcart\b/i.test(s)
        && /\b(abandon\w*|recover\w*|chhor\w*|left|leave)\b/i.test(s)
        && /\b(message|follow[- ]?up|email|remind\w*|recovery)\b/i.test(s)
        && !/\b(not listed|not available|no native|does not|doesn't|cannot|can't)\b/i.test(s));
    if (evidence163) {
      return say(language,
        `Yes — that is listed here: ${/[.!?]$/.test(evidence163) ? evidence163 : `${evidence163}.`} Want me to book a demo so you can see how it is set up?`,
        `Ji, ye yahan listed hai: ${/[.!?]$/.test(evidence163) ? evidence163 : `${evidence163}.`} Demo book kar dun taake aap setup dekh saken?`);
    }
    return say(language,
      'Proactive cart-abandonment messaging — messaging visitors who leave their cart — is not listed here, so I cannot promise it. I can connect you with the team to confirm, or book a demo so you can see what is listed.',
      'Cart chhorne walay visitors ko khud message karna (cart-abandonment messaging) yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Team se confirm karwa dun, ya demo book kar dun taake aap listed features dekh saken?');
  }

  // P-3 channel routing: a channel-capability ask must never fall
  // into the contact-details decline. A contact ask ("WhatsApp
  // number?") is not this intent.
  const channelAsk = /\b(whatsapp|instagram|facebook|messenger|telegram|sms)\b/.test(m)
    && !/\b(number|contact|call|reach|message you|dm you)\b/.test(m)
    && (/\b(work|works|working|support|supports|supported|channel|channels|also|too|only|integrat\w*|connect|available on|run on|runs on|use it on|on whatsapp|on instagram|on facebook)\b/.test(m)
      || /\bdo you (have|support|offer)\b/.test(m));
  if (channelAsk) {
    const channelLive = /\b(whatsapp|instagram|facebook|messenger|telegram)\b[^.\n]{0,60}\b(channel|integration)\b[^.\n]{0,40}\b(included|available|live|supported)\b/i.test(kb)
      || /\b(included|available|live|supported)\b[^.\n]{0,40}\b(whatsapp|instagram|facebook|messenger|telegram)\b[^.\n]{0,30}\b(channel|integration)\b/i.test(kb);
    if (channelLive) return null; // evidenced: grounded path quotes it
    const widgetEvidence = /\b(widget|snippet|embed)\b/i.test(kb);
    if (widgetEvidence || hasPlans) {
      return say(language,
        'Today it runs on your website via the widget snippet. I do not have WhatsApp or Instagram channels listed here, so I will not promise them. If you share your email, the team can update you if channels are added — or I can show you how the website agent works.',
        'Abhi ye aap ki website par widget snippet ke zariye chalta hai. WhatsApp ya Instagram channels mere paas listed nahi hain, is liye main wada nahi karunga. Email dein to team update kar degi jab channels add hon.');
    }
    return null;
  }

  // P-4 plan-fit: stated volume/team + a choosing intent.
  const need = parseVolumeNeed(message);
  const planFitAsk = (need.conversations !== undefined || need.visitors !== undefined || need.team !== undefined)
    && /\b(plan|which|recommend|fit|need|suitable|right for|choose|pick|enough|cover)\b/.test(m)
    // Limit-exhausted ask is not plan-fit (brain27: "free plan
    // mein 100 conversations khatam ho jayen to kya hoga?").
    && !/\b(khatam|exceed|exhaust|cross|run out|limit)\b/.test(m);
  if (planFitAsk && hasPlans) {
    const fit = recommendPlanFit(plans, need, language);
    if (fit) return fit;
  }

  // Seats / team members from the typed plan records (dump-parsed,
  // so a ranked-chunk miss can no longer decline an answerable fact).
  if (hasPlans && /\b(seats?|team members?|users?)\b/.test(m)
    && /\b(plan|subscription|extra seat|per seat|additional seat|included|include|how many)\b/.test(m)) {
    const asked = plans.find((p) => new RegExp(`\\b${p.name}\\b`, 'i').test(message));
    const asksExtra = /\b(extra|additional|add|more)\b[^?]{0,30}\b(seats?|users?|team members?)\b|\bper seat\b/.test(m);
    const extraPrice = asksExtra ? listedExtraSeatPrice(knowledge || '') : null;
    const extraLine = asksExtra
      ? (extraPrice
        ? ` An extra seat is $${extraPrice}.`
        : " I don't have extra-seat pricing listed here, so I won't invent a per-seat price — the team can confirm it.")
      : '';
    if (asked && asked.teamMembers !== undefined) {
      const others = plans.filter((p) => p !== asked && p.teamMembers !== undefined)
        .map((p) => `${p.name} ${p.teamMembers}`).join(', ');
      return say(language,
        `${asked.name} includes ${asked.teamMembers} team members.${others ? ` For comparison: ${others}.` : ''}${extraLine}`,
        `${asked.name} mein ${asked.teamMembers} team members included hain.${others ? ` Baqi plans: ${others}.` : ''}${extraLine}`);
    }
    const listed = plans.filter((p) => p.teamMembers !== undefined);
    if (listed.length > 0) {
      return say(language,
        `Listed team-member counts: ${listed.map((p) => `${p.name} ${p.teamMembers}`).join(', ')}.${extraLine}`,
        `Listed team-member counts: ${listed.map((p) => `${p.name} ${p.teamMembers}`).join(', ')}.${extraLine}`);
    }
    return null;
  }

  // Multi-website / multi-brand on one account: answer the listed
  // part (knowledge-base counts, Free one-site note), decline the
  // unlisted rule specifically. Never promise either way.
  if (hasPlans
    && (/\b(two|multiple|more than one|several|second)\b[^?]{0,40}\b(websites?|brands?|workspaces?|stores?|domains?|sites?)\b/.test(m)
      || /\bmulti[- ]?(site|brand|workspace|store)\b/.test(m)
      || /\bone account\b[^?]{0,40}\b(websites?|brands?|sites?)\b/.test(m)
      || /\bsame account\b[^?]{0,40}\b(websites?|brands?|sites?)\b/.test(m))) {
    const kbCounts = plans.filter((p) => p.knowledgeBases !== undefined)
      .map((p) => `${p.name} ${p.knowledgeBases}`).join(', ');
    const free = plans.find((p) => p.monthly === 0);
    const freeBit = free?.oneSiteNote ? ` The ${free.name} plan is listed as "try it on one site".` : '';
    return say(language,
      `${kbCounts ? `Plans include knowledge bases — ${kbCounts}.` : ''}${freeBit} Whether one account can span multiple websites or brands is not listed here, so I will not promise it either way. Share your email and the team can confirm the exact setup for your sites.`,
      `${kbCounts ? `Plans mein knowledge bases included hain — ${kbCounts}.` : ''}${freeBit} Ek account multiple websites par chal sakta hai ya nahi, ye listed nahi hai, is liye main wada nahi karunga. Email dein, team confirm kar degi.`);
  }

  // Analytics / reporting / dashboard visibility.
  if (/\b(analytics|reporting|reports?|conversions?|dashboard)\b/.test(m)
    && /\b(what|which|can i|do i|does|is|are|see|get|included|include|show|track|view)\b/.test(m)) {
    const advanced = plans.filter((p) => p.advancedAnalytics);
    const anyAnalytics = plans.filter((p) => p.analytics);
    const dashboardBits: string[] = [];
    if (/\bvisitor journeys?\b/i.test(kb)) dashboardBits.push('visitor journeys');
    if (/\bleads?\b/i.test(kb) && /\bdashboard\b/i.test(kb)) dashboardBits.push('leads');
    if (/\bbookings?\b/i.test(kb) && /\bdashboard\b/i.test(kb)) dashboardBits.push('bookings');
    if (/\brevenue\b[^.\n]{0,30}\broi\b|\broi\b[^.\n]{0,30}\brevenue\b/i.test(kb)) dashboardBits.push('revenue ROI');
    const dashBit = dashboardBits.length
      ? ` The dashboard shows ${dashboardBits.join(', ')}.`
      : '';
    if (advanced.length > 0) {
      const notListed = plans.filter((p) => !p.advancedAnalytics && p.monthly < advanced[0].monthly)
        .map((p) => p.name);
      return say(language,
        `Advanced analytics is included on ${advanced.map(planLabel).join(' and ')}.${notListed.length ? ` It is not listed on ${notListed.join(' or ')}.` : ''}${dashBit} Want help choosing a plan, or shall I book a demo?`,
        `Advanced analytics ${advanced.map(planLabel).join(' aur ')} par included hai.${dashBit}`);
    }
    if (anyAnalytics.length > 0) {
      return say(language,
        `Analytics is listed on ${anyAnalytics.map(planLabel).join(' and ')}.${dashBit}`,
        `Analytics ${anyAnalytics.map(planLabel).join(' aur ')} par listed hai.${dashBit}`);
    }
    if (/\banalytics\b/i.test(kb)) {
      return say(language,
        `Analytics is part of the listed features here.${dashBit} I do not have it broken down by plan in the details here, so I will not guess which plan includes it — the team can confirm.`,
        `Analytics listed features mein hai.${dashBit} Plan-wise tafseel mere paas nahi hai, is liye andaza nahi lagaunga.`);
    }
    return null;
  }

  // Human handoff / takeover (evidence-gated; no response-time promise).
  if (!/\b(?:don'?t|do not|never)\s+(?:want to\s+|need to\s+)?(?:talk|speak|connect)\b|\b(?:baat|bat)\s+(?:nahi|nahin)\s+(?:karni|karna)\b/.test(m)
    && /\b(human (takeover|handoff|agent)|take ?over|hand ?off|live agent|talk to a human|real person|speak to (a )?(human|person))\b/.test(m)) {
    if (/\b(human handoff|human takeover|take ?over|action inbox)\b/i.test(kb)) {
      const inbox = /\baction inbox\b/i.test(kb)
        ? ' Conversations that need a person land in the Action Inbox for your team to take over.'
        : ' Your team can step into a conversation when a person is needed.';
      return say(language,
        `Yes — human handoff is built in.${inbox} I cannot promise a response time for your team, since that depends on your own staffing.`,
        `Ji haan — human handoff built-in hai.${inbox}`);
    }
    return null;
  }

  // API / webhooks / integrations (evidence-gated, verbatim facts).
  if (/\b(api|webhooks?|integrations?|crm)\b/.test(m)
    && /\b(do you|have|support|offer|connect|send|sync|integrat\w*|available|is there)\b/.test(m)) {
    const webhook = /\bwebhooks?\b/i.test(kb);
    const api = /\bapi\b/i.test(kb);
    if (!webhook && !api) return null;
    const parts: string[] = [];
    if (webhook && api) parts.push('Yes — leads can be sent to your stack via webhook or the API');
    else if (webhook) parts.push('Yes — leads can be sent to your stack via webhook');
    else parts.push('Yes — there is API access for sending leads to your stack');
    if (/\b(email|slack)\b[^.\n]{0,40}\b(alert|notif)/i.test(kb)
      || /\balert\w*\b[^.\n]{0,40}\b(email|slack)\b/i.test(kb)) {
      parts.push('and your team can be alerted by email/Slack');
    }
    let tail = '.';
    if (/\bno native crm\b/i.test(kb)) tail = '. There is no native CRM sync — your CRM or automation tool takes it from the webhook.';
    return say(language, `${parts.join(' ')}${tail}`,
      `${parts.join(' ')}${tail}`);
  }

  // What the product does: a suggested chip on the homepage that
  // generic-declined live (2026-12-18). Same evidence gate as the
  // widget answer below; composed only from listed capabilities.
  if (/^\s*(what does (your|the|this) product do|what is (your|the|this) product|what does it do|what do you (do|offer)|tell me about (your|the) product)\s*[?.!]*$/.test(m)) {
    const scan = /\bscans? your website\b|\blearns? your (offers?|products?|services?|website)\b/i.test(kb);
    const snippet = /\b(widget snippet|single snippet|embed)\b/i.test(kb);
    const grounded = /\b(grounded|verified answers?|honest declines?)\b/i.test(kb);
    const leads = /\b(captures? leads?|lead capture|qualif\w+)\b/i.test(kb);
    const booking = /\b(books? demos?|demo booking|booking requests?|book a demo)\b/i.test(kb);
    // The AI-sales-agent identity is this product's own claim, not
    // every SaaS tenant's: a generic SaaS with plans (FlowDesk)
    // was described as an AI sales agent for websites. Only a KB
    // that itself says so (or evidences scan+snippet agent shape)
    // gets the identity sentence; other SaaS tenants fall through
    // to the evidenced feature list.
    const agentIdentity = /\b(ai sales agent|sales agent for (your|business) websites?|autonomous ai agent)\b/i.test(kb);
    if (agentIdentity || (scan && snippet)) {
      const bits = [
        scan ? 'scans your website to learn your products, pricing and policies' : '',
        snippet ? 'runs on your site as a chat widget you embed with one snippet' : 'runs on your website',
        grounded ? 'answers visitors only from your own knowledge, with honest declines instead of invented facts' : 'answers visitor questions from your own content',
        leads ? 'captures and qualifies leads for your team' : '',
        booking ? 'takes demo and appointment booking requests' : '',
      ].filter(Boolean);
      return say(language,
        `It is an AI sales agent for your website: it ${bits.join(', ')}. Want pricing, or shall I book a demo so you can see it on your own site?`,
        `Ye aap ki website ke liye AI sales agent hai: ye ${bits.join(', ')}.`);
    }
    return null;
  }

  // What the widget does (evidence-gated on widget/snippet/scan
  // wording in the tenant knowledge or the BurFlow supplement).
  if (/\b(what does (the |this |your )?widget do|what is (the |this )?widget|how does (the |this |your )?widget work)\b/.test(m)) {
    const scan = /\bscans? your website\b|\blearns? your (offers?|products?|services?|website)\b/i.test(kb);
    const snippet = /\b(widget snippet|single snippet|embed)\b/i.test(kb);
    const grounded = /\b(grounded|verified answers?|honest declines?)\b/i.test(kb);
    const leads = /\b(captures? leads?|lead capture|qualif\w+)\b/i.test(kb);
    if (scan || snippet) {
      const bits = [
        snippet ? 'you embed it on your website with a snippet' : 'it runs on your website',
        scan ? 'it scans your site to learn your offer' : '',
        grounded ? 'answers visitors from your own knowledge with verified answers and honest declines instead of invented facts' : 'answers visitor questions from your own content',
        leads ? 'captures and qualifies leads for your team' : '',
      ].filter(Boolean);
      return say(language,
        `The widget is the chat agent on your website: ${bits.join(', ')}. Want to see it on your own site with the free plan, or shall I book a demo?`,
        `Widget aap ki website par chat agent hai: ${bits.join(', ')}.`);
    }
    return null;
  }

  // Own-plan comparison ("Starter vs Pro difference?") must compare
  // the listed plans — the competitor template below misfired on it
  // live and answered with generic differentiation (2026-12-18 hunt).
  if (hasPlans && /\b(vs\.?|versus|difference|different|compare|compared)\b/.test(m)) {
    const namedPlans = plans.filter((p) =>
      new RegExp(`\\b${p.name}\\b`, 'i').test(message));
    if (namedPlans.length >= 2) {
      const [a, b] = namedPlans;
      const line = (p: PlanRecord) => [
        `${p.name} $${p.monthly}/mo`,
        p.conversations !== undefined ? `${p.conversations.toLocaleString('en-US')} conversations/mo` : '',
        p.teamMembers !== undefined ? `${p.teamMembers} team member${p.teamMembers === 1 ? '' : 's'}` : '',
        p.knowledgeBases !== undefined ? `${p.knowledgeBases} knowledge base${p.knowledgeBases === 1 ? '' : 's'}` : '',
        p.documents !== undefined ? `${p.documents.toLocaleString('en-US')} documents` : '',
        p.advancedAnalytics ? 'advanced analytics' : '',
      ].filter(Boolean).join(', ');
      return say(language,
        `Here is the listed difference — ${line(a)}; ${line(b)}. Want help choosing between them, or shall I book a demo?`,
        `Listed farq ye hai — ${line(a)}; ${line(b)}.`);
    }
  }

  // Comparison vs a named competitor / generic chatbot: own listed
  // facts only, never a claim about the other product.
  if (/\b(intercom|drift|tidio|crisp|zendesk|livechat|hubspot|chatbots?)\b/.test(m)
    || /\b(different from|difference between|compare[ds]? (to|with)|vs\.?|versus|why (choose|pick) (you|this))\b/.test(m)) {
    const clauses: string[] = [];
    if (/\bscans? your website\b|\blearns? your (offers?|products?|services?|website)\b/i.test(kb)) {
      clauses.push('it scans your website and learns your offers');
    }
    if (/\b(grounded|verified answers?|never guess|declines? rather than|confidence)\b/i.test(kb)) {
      clauses.push('answers only from verified details and declines rather than guesses');
    }
    if (/\bqualif\w+\b/i.test(kb)) clauses.push('qualifies visitors');
    if (/\b(captures? leads?|lead capture)\b/i.test(kb)) clauses.push('captures leads');
    if (/\b(books? demos?|demo booking|book a demo|booking)\b/i.test(kb)) clauses.push('books demos');
    if (clauses.length >= 2) {
      return say(language,
        `I cannot speak for other tools, but here is what is listed here: ${clauses.join(', ')} — an AI sales agent for your site, not a generic FAQ bot. Want to see it on your own website with the free plan?`,
        `Doosre tools ke baare mein main dawa nahi kar sakta, lekin yahan jo listed hai woh ye hai: ${clauses.join(', ')}.`);
    }
    return null;
  }

  return null;
}

/**
 * P-5 (SaaS side): a price objection is answered with the listed
 * value stack — free start, listed yearly saving, right-sized plan —
 * never with a discount decline. A discount/code ask is NOT this
 * intent; the existing objection/decline paths answer that question.
 */
export function buildSaasObjectionAnswer(
  message: string,
  knowledge: string,
  language: CapabilityLanguage = 'en',
  history: string[] = [],
): string | null {
  const m = (message || '').toLowerCase();
  if (!/\b(too expensive|expensive|pricey|overpriced|cheaper|mehnga|mehenga|mehngi|costs? too much|lot of money)\b/.test(m)) {
    return null;
  }
  if (/\b(discount|promo|coupon|code|offer|deal|sale)\b/.test(m)) return null;
  const plans = parsePlanTable(knowledge || '');
  if (plans.length < 2) return null;
  const facts: string[] = [];
  const free = plans.find((p) => p.monthly === 0);
  if (free) {
    facts.push(`you can start on ${free.name} (${fmtMoney(0)}${free.conversations !== undefined ? `, ${fmtNum(free.conversations)} conversations/mo` : ''}) and only upgrade when the volume proves it`);
  }
  const yearly = plans.filter((p) => p.monthly > 0 && p.yearly !== undefined
    && p.yearly < p.monthly * 12);
  if (yearly.length > 0) {
    const list = yearly.map((p) => `${p.name} ${fmtMoney(p.yearly as number)}/year instead of ${fmtMoney(p.monthly * 12)}`).join(', ');
    facts.push(`yearly billing is listed lower than 12 monthly payments (${list})`);
  } else if (/\b(yearly|annual)\b[^.\n]{0,60}\b(save|saving|discount|20\s?%|lower)\b/i.test(knowledge)
    || /\bsave\b[^.\n]{0,40}\b(yearly|annual|20\s?%)\b/i.test(knowledge)) {
    facts.push('yearly billing is listed with a saving versus monthly');
  }
  // Right-size from volume stated earlier in the conversation.
  const historyNeed = parseVolumeNeed(history.join(' '));
  if (historyNeed.conversations !== undefined || historyNeed.visitors !== undefined
    || historyNeed.team !== undefined) {
    const fit = recommendPlanFit(plans, historyNeed, language);
    if (fit) facts.push(fit.replace(/\s*Want me to book.*$/, ''));
  }
  if (facts.length === 0) return null;
  return say(language,
    `Fair point. Here is what is actually listed: ${facts.join('; ')}. Tell me roughly how many visitors or conversations you expect a month and I will point you at the smallest plan that covers it — or start free and see real numbers first.`,
    `Samajh sakta hoon. Jo asal listed hai woh ye hai: ${facts.join('; ')}.`);
}

/**
 * P-5 (store side): when the card pool missed the pack variant, the
 * same-product 2-pack saving may still be listed as KB text. Quote it
 * only when a single price and a 2-pack price are both listed for the
 * product named in the conversation — arithmetic on listed facts,
 * never an invented saving.
 */
export function buildStorePackSavingFallback(
  message: string,
  knowledge: string,
  language: CapabilityLanguage = 'en',
  history: string[] = [],
): string | null {
  if (!/\b(too expensive|expensive|pricey|overpriced|cheaper|mehnga|mehenga|mehngi|sasta)\b/i.test(message)) {
    return null;
  }
  const stop = new Set(['the', 'how', 'much', 'price', 'cost', 'expensive', 'too', 'that', 'this',
    'what', 'for', 'please', 'want', 'need', 'dog', 'cat', 'pet', 'get', 'hot', 'walks', 'walk']);
  const naming = [...history].reverse().join(' ').toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/).filter((w) => w.length > 2 && !stop.has(w));
  const terms = [...new Set(naming)].slice(0, 6);
  if (terms.length === 0) return null;
  const lines = kbLines((knowledge || ''))
    .map((l) => l.replace(/^\[[^\]]{1,120}\]\s*/, '').trim())
    .filter((l) => l.length > 0 && l.length <= 400);
  const money = (l: string) => {
    const m = l.match(/(A\$|US\$|NZ\$|CA\$|HK\$|AUD|USD|EUR|GBP|NZD|CAD|\$|€|£)\s?(\d[\d,]*(?:\.\d{1,2})?)/i);
    return m ? { symbol: currencySymbolForToken(m[1]), value: num(m[2]) } : null;
  };
  const termHits = (l: string) => terms.filter((t) => new RegExp(`\\b${t}`, 'i').test(l)).length;
  let single: { symbol: string; value: number; title: string } | null = null;
  let pack: { symbol: string; value: number } | null = null;
  for (const line of lines) {
    const price = money(line);
    if (!price) continue;
    const isPack = /\b2[- ]?pack|two[- ]?pack\b/i.test(line);
    if (isPack) {
      // Pack line must belong to the named product (share a term).
      if (termHits(line) >= 1 && !pack) pack = price;
    } else if (!/\bbundle|combo\b/i.test(line) && termHits(line) >= Math.min(2, terms.length)) {
      if (!single) {
        const title = (line.match(/Product:\s*([^|]+)/i)?.[1] || '').trim();
        single = { ...price, title };
      }
    }
  }
  if (!single || !pack || single.symbol !== pack.symbol) return null;
  if (!(pack.value > single.value && pack.value < single.value * 2)) return null;
  const saving = (single.value * 2 - pack.value).toFixed(2);
  const name = single.title || 'It';
  return say(language,
    `Fair point. One listed saving: the ${name} 2-Pack is ${pack.symbol}${pack.value.toFixed(2)} versus two singles at ${single.symbol}${single.value.toFixed(2)} each — that saves ${single.symbol}${saving}.`,
    `Samajh sakta hoon. Ek listed bachat ye hai: ${name} 2-Pack ${pack.symbol}${pack.value.toFixed(2)} hai, do alag ${single.symbol}${single.value.toFixed(2)} each — ${single.symbol}${saving} ki bachat hoti hai.`);
}
