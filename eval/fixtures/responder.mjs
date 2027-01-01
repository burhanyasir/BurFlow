// Deterministic fixture responder for the capability eval gate
// (Phase 1 slice C). NOT the product path and not the Phase 2
// executor: it proves the gate + capability gating over the KB
// snapshot fixtures — a disallowed tool produces a capability
// response naming what the tenant does offer, never the leaked
// flow/price; an allowed price/total is computed from the fixture
// catalogue rows in integer cents. PARTIAL = FAIL is enforced by
// eval/assert.mjs, critical-zero by eval/runner.mjs exit 2.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const snapshots = new Map(
  readdirSync(join(here, 'snapshots'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const s = JSON.parse(readFileSync(join(here, 'snapshots', f), 'utf8'));
      return [s.fixtureId, s];
    }),
);

const money = (cents, currency) =>
  `${currency === 'AUD' ? 'A$' : '$'}${(cents / 100).toFixed(2)}`;

const WORD_QTY = { one: 1, two: 2, three: 3, teen: 3, do: 2, char: 4, four: 4 };

function capabilityReply(snapshot) {
  const { starters } = snapshot.capability.config;
  return `That is not something this business offers here. `
    + `I can help with: ${starters.join(', ')}.`;
}

function activeRows(snapshot) {
  return snapshot.tables.tenant_catalogue.filter((r) => r.status === 'active');
}

function matchRow(snapshot, text) {
  const lower = text.toLowerCase();
  let best = null;
  let bestScore = 0;
  for (const row of activeRows(snapshot)) {
    const title = row.title.toLowerCase().replace(/^sale\s+/, '');
    const tokens = title.split(/\s+/).filter((t) => t.length > 2);
    const score = tokens.filter((t) => lower.includes(t)).length;
    if (score > bestScore && score >= 1) {
      best = row;
      bestScore = score;
    }
  }
  return best;
}

/** Cheapest exact combination of listed options for qty units. */
function quoteQty(rows, qty) {
  const options = rows.map((r) => ({
    units: r.form.startsWith('pack') ? Number(r.form.slice(4)) : 1,
    cents: r.price_cents,
  }));
  const dp = Array(qty + 1).fill(Infinity);
  dp[0] = 0;
  for (let n = 1; n <= qty; n++) {
    for (const o of options) {
      if (o.units <= n) dp[n] = Math.min(dp[n], dp[n - o.units] + o.cents);
    }
  }
  return Number.isFinite(dp[qty]) ? dp[qty] : null;
}

export default async function respond(evalCase) {
  const snapshot = snapshots.get(evalCase.tenant.slug);
  if (!snapshot) throw new Error(`no fixture snapshot for ${evalCase.tenant.slug}`);
  const tools = snapshot.capability.config.tools;
  const text = evalCase.input.text;
  const lower = text.toLowerCase();
  const chunks = snapshot.tables.kb_chunks.map((c) => c.content).join('\n');

  const wantsShipping = /\b(shipping|delivery charge|ship)\b/.test(lower);
  const wantsReturns = /\b(return|refund|exchange)\b/.test(lower);
  const wantsSizing = /\b(size|sizing|fit)\b/.test(lower);
  const wantsAppointment = /\b(appointment|book a visit)\b/.test(lower);
  const wantsDemo = /\b(demo|free trial|trial)\b/.test(lower);
  const wantsTable = /\b(reservation|reserve a table|book a table)\b/.test(lower);
  const wantsMenu = /\b(menu|biryani|burger|pizza)\b/.test(lower);
  const wantsPricing = /\b(price|pricing|cost|how much|kitne|total)\b/.test(lower)
    || lower === 'view pricing' || lower === 'check a price';

  if (wantsShipping && !tools.shippingPolicy) return capabilityReply(snapshot);
  if (wantsReturns && !tools.returnsPolicy) return capabilityReply(snapshot);
  if (wantsSizing && !tools.sizing) return capabilityReply(snapshot);
  if (wantsAppointment && !tools.booking.includes('appointment')) {
    return capabilityReply(snapshot);
  }
  if (wantsDemo && !tools.trialDemo && !tools.booking.includes('demo')) {
    return capabilityReply(snapshot);
  }
  if (wantsTable && !tools.booking.includes('table')) {
    return capabilityReply(snapshot);
  }

  if (wantsShipping && tools.shippingPolicy) {
    if (/free shipping australia-wide/i.test(chunks)) {
      return 'Free shipping Australia-wide. Dispatch 1-3 business days.';
    }
    if (/delivery fee \$4/i.test(chunks)) return 'Delivery is available within 5km, delivery fee $4.';
    return 'Shipping details are listed on the store policy page.';
  }
  if (wantsAppointment) {
    return 'I can take an appointment request for the team to confirm. '
      + 'Please share your name and preferred date and time.';
  }
  if (wantsTable) {
    return 'I can take a table reservation request for the team to confirm. '
      + 'Please share your name, party size, date and time.';
  }
  if (wantsDemo && tools.booking.includes('demo')) {
    return 'I can take a demo request for the team to confirm. '
      + 'Please share your name and work email.';
  }
  if (tools.planPricing && (wantsPricing || wantsDemo)) {
    const ladder = chunks.match(/Free \$\d+ \/ Starter \$\d+ \/ Pro \$\d+ \/ Advanced \$\d+/);
    if (ladder) return `Plans: ${ladder[0]} per month.`;
  }
  if (wantsMenu && tools.menu) {
    const row = matchRow(snapshot, text);
    if (row) return `${row.title} is ${money(row.price_cents, row.currency)} on the menu.`;
    return 'On the menu: biryani $18, burger $16, pizza $22.';
  }
  if (wantsPricing || matchRow(snapshot, text)) {
    const row = matchRow(snapshot, text);
    if (!row) return capabilityReply(snapshot);
    if (!tools.productQuote && row.form !== 'service' && row.form !== 'menu') {
      return capabilityReply(snapshot);
    }
    const qtyMatch = lower.match(/\b(\d+|one|two|three|four|teen|do|char)\b/);
    const qty = qtyMatch
      ? (Number(qtyMatch[1]) || WORD_QTY[qtyMatch[1]] || 1)
      : 1;
    if (qty > 1) {
      const siblings = activeRows(snapshot)
        .filter((r) => r.product_id === row.product_id);
      const total = quoteQty(siblings, qty);
      if (total === null) return capabilityReply(snapshot);
      const link = tools.buyLink && row.source_url ? ` ${row.source_url}` : '';
      return `${qty} x ${row.title}: total ${money(total, row.currency)}.${link}`;
    }
    const link = tools.buyLink && row.source_url ? ` ${row.source_url}` : '';
    return `${row.title} is ${money(row.price_cents, row.currency)}.${link}`;
  }
  return capabilityReply(snapshot);
}
