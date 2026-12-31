/**
 * Structured-data extraction for the website scanner: labelled
 * product/FAQ/business facts from JSON-LD and Shopify-style
 * /products.json feeds. Mirrors the knowledge-pipeline crawler's
 * extractor (saas-core cannot depend on that package).
 */
// ─── Structured data (JSON-LD + Shopify product records) ──────────
//
// Product facts (price, variants, availability) often live only in
// JSON-LD or the storefront product feed, not in visible page text.
// Extract them as clearly labelled lines so chunking/retrieval can
// surface an exact price instead of the model guessing one.


// ─── Linear HTML scanning (security14 ReDoS class) ────────────────────────
// Fetched pages are attacker-controlled (tenant/visitor-supplied URLs,
// multi-MB caps). Lazy-span regexes (`<script…>([\s\S]*?)</script>`,
// `<[^>]+>`, `<!--[\s\S]*?-->`) rescan to end-of-input from every
// unclosed opening tag — quadratic event-loop block per request
// (40KB of '<p' repeats ≈ 2.4s; a capped 2-5MB page = minutes).
// security5 fixed the knowledge-pipeline parsers; these are the same
// class on the scanner/preview/widget surfaces. All scanners below
// walk indexOf positions once and never backtrack.

/** Replace every `<…>` tag with a space, linear. Unclosed '<' is text. */
export function linearStripTags(html: string): string {
  const parts: string[] = [];
  let pos = 0;
  for (;;) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) { parts.push(html.slice(pos)); break; }
    const gt = html.indexOf('>', lt + 1);
    if (gt === -1) { parts.push(html.slice(pos)); break; }
    if (gt === lt + 1) { parts.push(html.slice(pos, gt + 1)); pos = gt + 1; continue; }
    parts.push(html.slice(pos, lt), ' ');
    pos = gt + 1;
  }
  return parts.join('');
}

/** Remove complete `<!-- … -->` comments, linear. Unclosed stays. */
export function linearRemoveHtmlComments(html: string): string {
  const parts: string[] = [];
  let pos = 0;
  for (;;) {
    const open = html.indexOf('<!--', pos);
    if (open === -1) { parts.push(html.slice(pos)); break; }
    const close = html.indexOf('-->', open + 4);
    if (close === -1) { parts.push(html.slice(pos)); break; }
    parts.push(html.slice(pos, open), ' ');
    pos = close + 3;
  }
  return parts.join('');
}

/**
 * Remove complete `<name …>…</name>` blocks for the given names
 * (first close wins, like the old lazy regex), linear: a name whose
 * close tag never appears is marked dead and never rescanned.
 */
export function linearRemoveTagBlocks(html: string, names: ReadonlySet<string>): string {
  const lower = html.toLowerCase();
  const dead = new Set<string>();
  const parts: string[] = [];
  let pos = 0; // emitted up to here
  let i = 0;   // scan cursor
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    let name: string | null = null;
    for (const candidate of names) {
      if (dead.has(candidate)) continue;
      if (!lower.startsWith(candidate, lt + 1)) continue;
      const next = lower[lt + 1 + candidate.length];
      if (next === undefined || next === '>' || next === '/' || /\s/.test(next)) { name = candidate; break; }
    }
    if (!name) { i = lt + 1; continue; }
    const gt = html.indexOf('>', lt + 1);
    if (gt === -1) break;
    const close = lower.indexOf(`</${name}`, gt + 1);
    if (close === -1) { dead.add(name); i = gt + 1; continue; }
    const closeGt = html.indexOf('>', close);
    if (closeGt === -1) break;
    parts.push(html.slice(pos, lt), ' ');
    pos = closeGt + 1;
    i = pos;
  }
  parts.push(html.slice(pos));
  return parts.join('');
}

/** Inner HTML of complete `<tag>…</tag>` blocks whose open tag passes
 *  `accept`, capped. Linear; no close tag remaining ends the scan. */
export function linearTagBlockInners(
  html: string,
  tag: string,
  cap: number,
  accept?: (openTagText: string) => boolean,
): string[] {
  const lower = html.toLowerCase();
  const results: string[] = [];
  let pos = 0;
  while (results.length < cap) {
    let open = -1;
    let scan = pos;
    for (;;) {
      const idx = lower.indexOf(`<${tag}`, scan);
      if (idx === -1) break;
      const next = lower[idx + tag.length + 1];
      if (next === undefined || next === '>' || next === '/' || /\s/.test(next)) { open = idx; break; }
      scan = idx + 1;
    }
    if (open === -1) break;
    const gt = html.indexOf('>', open);
    if (gt === -1) break;
    const close = lower.indexOf(`</${tag}`, gt + 1);
    if (close === -1) break;
    const closeGt = html.indexOf('>', close);
    if (closeGt === -1) break;
    if (!accept || accept(html.slice(open, gt + 1))) {
      results.push(html.slice(gt + 1, close));
    }
    pos = closeGt + 1;
  }
  return results;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return linearStripTags(value.slice(0, 8192)).replace(/\s+/g, ' ').trim();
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
    const currency = normalizeCrawlCurrency(textOf(offer.priceCurrency ?? spec?.priceCurrency ?? '')) || '';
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
 *  that is dropped rather than stored as a broken Image line.
 *  Twin of knowledge-pipeline parsers. */
function normalizeImageUrl(raw: string): string {
  const url = raw.trim();
  if (url.startsWith('//')) return `https:${url}`;
  return /^https?:\/\//i.test(url) ? url : '';
}

/** Bounded linear scan of one tag type's opening tags. */
function scanTags(html: string, name: string): string[] {
  const lower = html.toLowerCase();
  const tags: string[] = [];
  let pos = 0;
  for (let n = 0; n < 200; n++) {
    const open = lower.indexOf(`<${name}`, pos);
    if (open === -1) break;
    const gt = html.indexOf('>', open);
    if (gt === -1) break;
    tags.push(html.slice(open, Math.min(gt + 1, open + 2048)));
    pos = gt + 1;
  }
  return tags;
}

/** Page base for resolving relative image URLs: canonical link or
 *  og:url. Without it a relative og:image was dropped and the card
 *  rendered the letter placeholder. Twin of knowledge-pipeline. */
function pageBaseUrl(html: string): string {
  for (const tag of scanTags(html, 'link')) {
    if (!/rel\s*=\s*["'][^"']*canonical/i.test(tag)) continue;
    const m = tag.match(/href\s*=\s*["']([^"']+)["']/i);
    if (m && /^https?:\/\//i.test(m[1].trim())) return m[1].trim();
  }
  for (const tag of scanTags(html, 'meta')) {
    if (!/property\s*=\s*["']og:url["']/i.test(tag)) continue;
    const m = tag.match(/content\s*=\s*["']([^"']+)["']/i);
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
 *  block with no image of its own (rescan prep). Relative values
 *  resolve against the page base. Bounded linear meta scan. */
function ogImageUrl(html: string): string {
  const base = pageBaseUrl(html);
  for (const tag of scanTags(html, 'meta')) {
    if (!/(?:property|name)\s*=\s*["'](?:og:image|twitter:image)["']/i.test(tag)) continue;
    const m = tag.match(/content\s*=\s*["']([^"']+)["']/i);
    if (m) {
      const resolved = resolveImageUrl(m[1], base);
      if (resolved) return resolved;
    }
  }
  return '';
}

/** Extract labelled product/FAQ/business facts from JSON-LD blocks. */
export function extractJsonLdText(html: string): string {
  const blocks = linearTagBlockInners(html, 'script', 50,
    (tagText) => /type\s*=\s*["']application\/ld\+json["']/i.test(tagText));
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

  // Iterative with a node budget: deeply nested JSON-LD must not
  // overflow the stack (the old recursive walk could be crashed by a
  // crafted page) or run unbounded.
  const walk = (root: unknown): void => {
    const stack: unknown[] = [root];
    let budget = 20000;
    while (stack.length && budget-- > 0) {
    const node = stack.pop();
    if (Array.isArray(node)) { stack.push(...[...node].reverse()); continue; }
    const obj = asRecord(node);
    if (!obj) continue;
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
      // Product image for cards: string, array, or ImageObject.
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

    stack.push(...Object.values(obj).reverse());
    }
  };

  for (const block of blocks) {
    try { walk(JSON.parse(block.slice(0, 524288).trim())); } catch { /* malformed JSON-LD — skip */ }
  }
  return out.join('\n\n');
}

/**
 * Crawl currency/locale normalization (ops 1632). CRAWL_CURRENCY and
 * tenant-supplied currency went raw into the cart_currency cookie and
 * into product records ("Price: banana 59.95" indexed into the KB;
 * ' aud ' mislabelled every price), and CRAWL_LOCALE went raw into
 * Accept-Language, where CRLF junk throws inside fetch Headers and
 * kills the crawl. Honour only an ISO-4217-shaped code (trimmed,
 * uppercased) / BCP-47-shaped locale; junk is ignored (prices read
 * "currency unconfirmed", locale falls back to en-US).
 * scripts/validate-env.js mirrors this exactly.
 */
export function normalizeCrawlCurrency(raw: string | null | undefined): string | undefined {
  const v = String(raw || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(v) ? v : undefined;
}

export function normalizeCrawlLocale(raw: string | null | undefined): string | undefined {
  const v = String(raw || '').trim();
  return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(v) ? v : undefined;
}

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
export function formatShopifyProducts(payload: unknown, origin: string, currencyHint?: string): ShopifyProductRecord[] {
  const currency = normalizeCrawlCurrency(currencyHint);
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
    // Hunt 1353: a hostile handle must not mint a megabyte product
    // URL that then lives in scanned_pages/kb_documents. 2048 is the
    // house URL cap (see MAX_CRAWL_URL_CHARS in website-scanner).
    if (url.length > 2048) continue;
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
    // Headline range from purchasable variants only: quoting the
    // cheapest (unavailable) variant is a wrong-price answer. Fall
    // back to all variants only when availability is unknown.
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

