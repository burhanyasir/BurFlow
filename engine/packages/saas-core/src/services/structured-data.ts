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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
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
    const price = textOf(offer.price ?? offer.lowPrice ?? '');
    const high = textOf(offer.highPrice ?? '');
    const currency = textOf(offer.priceCurrency ?? '');
    if (price) {
      lines.push(`Price: ${currency ? currency + ' ' : ''}${price}${high && high !== price ? ` - ${high}` : ''}`);
    }
    const availability = textOf(offer.availability ?? '');
    if (availability) {
      lines.push(`Availability: ${availability.split('/').pop()}`);
    }
    const url = textOf(offer.url ?? '');
    if (url) lines.push(`URL: ${url}`);
  }
  return lines;
}

/** Extract labelled product/FAQ/business facts from JSON-LD blocks. */
export function extractJsonLdText(html: string): string {
  const blocks = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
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
    const type = textOf(obj['@type']).toLowerCase();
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
    const raw = block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
    try { walk(JSON.parse(raw)); } catch { /* malformed JSON-LD — skip */ }
  }
  return out.join('\n\n');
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
    const prices = variants.map((v) => parseFloat(textOf(v.price))).filter((n) => Number.isFinite(n));
    if (prices.length > 0) {
      const min = Math.min(...prices);
      const max = Math.max(...prices);
      const prefix = currency ? `${currency} ` : '';
      lines.push(max > min
        ? `Price: ${prefix}${min.toFixed(2)} - ${prefix}${max.toFixed(2)}`
        : `Price: ${prefix}${min.toFixed(2)}`);
    }
    for (const variant of variants.slice(0, 20)) {
      const vTitle = textOf(variant.title);
      const vPrice = textOf(variant.price);
      const compare = textOf(variant.compare_at_price ?? '');
      const available = variant.available;
      const parts = [
        vTitle && vTitle !== 'Default Title' ? `Variant: ${vTitle}` : 'Variant: Default',
        vPrice ? `Price: ${currency ? currency + ' ' : ''}${vPrice}` : '',
        compare && compare !== vPrice ? `Compare-at price: ${currency ? currency + ' ' : ''}${compare}` : '',
        typeof available === 'boolean' ? `Availability: ${available ? 'In stock' : 'Out of stock'}` : '',
      ].filter(Boolean);
      lines.push(parts.join(' | '));
    }
    const images = (Array.isArray(product.images) ? product.images : [])
      .map(asRecord).filter((i): i is Record<string, unknown> => !!i);
    const imageSrc = textOf(images[0]?.src ?? product.image ?? '');
    if (imageSrc) lines.push(`Image: ${imageSrc}`);
    if (variants.length > 0 && variants.every((v) => v.available === false)) {
      lines.push('Availability: Out of stock');
    } else if (variants.some((v) => v.available === true)) {
      lines.push('Availability: In stock');
    }
    records.push({ title, url, content: lines.join('\n') });
  }
  return records;
}

