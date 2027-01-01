#!/usr/bin/env node
// KB snapshot exporter (Phase 1 slice C, spec §6).
//
// Read-only, allowlist-only: input is a snapshot/backup dump (JSON
// file), never live prod in the request path. Only the tables and
// columns below can leave; everything else is dropped and reported
// by name. Secrets/credentials/payment data have no allowlisted
// column to hide in, and free text is scrubbed for token shapes,
// emails and phone numbers as defence in depth. Tenant slug/id,
// owner identity and domains are replaced with fixture ids/hosts
// (domain *shape* kept: myshopify/shopify/store suffixes survive so
// store-domain signals still fire); product titles/prices are public
// catalogue facts and are kept verbatim — they are the test.
//
// Usage:
//   node eval/snapshot/exporter.mjs --in dump.json \
//     --fixture-id fixture-commerce --commit ea64325d \
//     --exported-at 2027-01-01 --out eval/fixtures/snapshots/fixture-commerce.json
// Dump shape: { tenant: {...}, tables: { kb_documents: [...], ... },
//               capability: {...}, hardShapes: [...], evalCases?: [...] }
// `capability` is the stored CapabilityConfig (core-types
// serializeCapabilityConfig shape) resolved for the tenant; the
// exporter stamps it through after a shape check, TS tests pin it
// against capabilityConfigForVertical so it cannot drift.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SNAPSHOT_SCHEMA_VERSION = 1;

/** The allowlist. A table/column not named here cannot be exported. */
export const ALLOWLIST = {
  tenant: ['business_type', 'industry', 'category', 'currency', 'locale'],
  knowledge_bases: ['name', 'status', 'document_count', 'total_chunks'],
  kb_documents: ['source_type', 'source_url', 'status', 'chunk_count'],
  kb_chunks: ['content', 'metadata'],
  tenant_catalogue: [
    'product_id', 'title', 'form', 'variant', 'price_cents', 'currency',
    'compare_at_cents', 'source_url', 'source_hash', 'observed_at',
    'valid_until', 'approved_by_owner', 'status',
  ],
};

/** Chunk metadata keys that may leave (title/url shape only). */
const METADATA_ALLOWLIST = ['title', 'source_url', 'url'];

const FORBIDDEN_KEY = /(password|secret|token|api[_-]?key|credential|owner|email|phone|stripe|whop|payout|bank|session|cookie|auth)/i;

function fixtureHost(originalHost, fixtureId) {
  const host = String(originalHost || '').toLowerCase();
  if (host.endsWith('.myshopify.com')) return `${fixtureId}.myshopify.com`;
  if (host.includes('shopify')) return `${fixtureId}.shopify.example`;
  if (host.endsWith('.store')) return `${fixtureId}.store`;
  if (host.startsWith('shop.')) return `shop.${fixtureId}.example`;
  return `${fixtureId}.example`;
}

/** Replace a URL's host with the fixture host, keep path shape. */
export function fixtureUrl(raw, fixtureId) {
  if (!raw) return raw ?? null;
  try {
    const u = new URL(String(raw));
    return `https://${fixtureHost(u.hostname, fixtureId)}${u.pathname}`;
  } catch {
    return null; // unparseable URL drops rather than leaking raw text
  }
}

const SECRET_PATTERNS = [
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted-secret]'],
  [/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [redacted-secret]'],
  [/\b(api[_-]?key|password|secret|token)\s*[:=]\s*\S+/gi, '$1=[redacted-secret]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, 'contact@fixture.example'],
  [/(?<!\d)(?:\+?\d[\s-]?){9,14}\d(?!\d)/g, '+00 000 000 000'],
];

/**
 * Scrub free text: secret shapes, emails, phones, the tenant's own
 * slug/name/domain. Returns {text, redactions}.
 */
export function scrubText(raw, { fixtureId, tenantSlug, tenantName, tenantDomain } = {}) {
  let text = String(raw ?? '');
  let redactions = 0;
  for (const [re, replacement] of SECRET_PATTERNS) {
    text = text.replace(re, () => { redactions++; return replacement; });
  }
  const swaps = [
    [tenantSlug, fixtureId],
    [tenantName, fixtureId],
    [tenantDomain, fixtureId ? `${fixtureId}.example` : null],
  ];
  for (const [from, to] of swaps) {
    if (!from || !to || from === to) continue;
    const escaped = String(from).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escaped, 'gi'), () => { redactions++; return to; });
  }
  // Any remaining absolute URL keeps only its path shape.
  text = text.replace(/https?:\/\/[^\s)"']+/g, (m) => {
    redactions++;
    return fixtureUrl(m, fixtureId) || '[redacted-url]';
  });
  return { text, redactions };
}

function pickAllowlisted(row, columns, dropped) {
  const out = {};
  for (const [key, value] of Object.entries(row || {})) {
    if (columns.includes(key)) out[key] = value;
    else dropped.add(key);
  }
  return out;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function snapshotContentHash(snapshot) {
  const { contentHash, ...rest } = snapshot;
  return createHash('sha256').update(canonicalJson(rest)).digest('hex');
}

/**
 * Build one fixture snapshot from a dump. Pure: same dump + stamps
 * in, byte-identical snapshot out (ids are sequential, hash is over
 * canonical JSON). Throws on a missing fixture id / commit stamp —
 * an unstamped fixture is not a fixture (spec §6.3).
 */
export function buildSnapshot(dump, { fixtureId, sourceDeployCommit, exportedAt } = {}) {
  if (!fixtureId || !/^fixture-[a-z0-9-]+$/.test(fixtureId)) {
    throw new Error('fixtureId must look like fixture-<kebab>');
  }
  if (!sourceDeployCommit) throw new Error('sourceDeployCommit stamp required');
  if (!exportedAt) throw new Error('exportedAt stamp required');
  const tenantIn = dump?.tenant || {};
  const tablesIn = dump?.tables || {};
  const droppedTables = Object.keys(tablesIn)
    .filter((t) => !(t in ALLOWLIST)).sort();
  const droppedColumns = new Set();
  let redactions = 0;
  const scrub = (raw) => {
    const r = scrubText(raw, {
      fixtureId,
      tenantSlug: tenantIn.slug,
      tenantName: tenantIn.name,
      tenantDomain: tenantIn.domain,
    });
    redactions += r.redactions;
    return r.text;
  };

  const tenant = pickAllowlisted(tenantIn, ALLOWLIST.tenant, droppedColumns);
  // Settings JSON is never copied wholesale; only the business
  // industry/website shape survives, host replaced.
  const settings = typeof tenantIn.settings === 'string'
    ? safeParse(tenantIn.settings) : tenantIn.settings;
  if (settings?.business && typeof settings.business === 'object') {
    tenant.business = {};
    if (settings.business.industry) tenant.business.industry = settings.business.industry;
    if (settings.business.website) {
      tenant.business.website = fixtureUrl(settings.business.website, fixtureId);
    }
  }

  const kbIdMap = new Map();
  const knowledgeBases = (tablesIn.knowledge_bases || []).map((row, i) => {
    const picked = pickAllowlisted(row, ALLOWLIST.knowledge_bases, droppedColumns);
    const id = `kb-${i + 1}`;
    if (row.id) kbIdMap.set(row.id, id);
    return { id, tenant_id: fixtureId, ...picked, name: scrub(picked.name || id) };
  });

  const docIdMap = new Map();
  const kbDocuments = (tablesIn.kb_documents || []).map((row, i) => {
    const picked = pickAllowlisted(row, ALLOWLIST.kb_documents, droppedColumns);
    const id = `doc-${i + 1}`;
    if (row.id) docIdMap.set(row.id, id);
    return {
      id,
      tenant_id: fixtureId,
      knowledge_base_id: kbIdMap.get(row.knowledge_base_id) || 'kb-1',
      ...picked,
      source_url: fixtureUrl(picked.source_url, fixtureId),
    };
  });

  const kbChunks = (tablesIn.kb_chunks || []).map((row, i) => {
    const picked = pickAllowlisted(row, ALLOWLIST.kb_chunks, droppedColumns);
    const metadataIn = typeof picked.metadata === 'string'
      ? safeParse(picked.metadata) || {} : picked.metadata || {};
    const metadata = {};
    for (const key of METADATA_ALLOWLIST) {
      if (metadataIn[key] === undefined) continue;
      metadata[key] = key === 'title'
        ? scrub(metadataIn[key])
        : fixtureUrl(metadataIn[key], fixtureId);
    }
    for (const key of Object.keys(metadataIn)) {
      if (!METADATA_ALLOWLIST.includes(key)) droppedColumns.add(`metadata.${key}`);
    }
    return {
      id: `chunk-${i + 1}`,
      tenant_id: fixtureId,
      document_id: docIdMap.get(row.document_id) || 'doc-1',
      knowledge_base_id: kbIdMap.get(row.knowledge_base_id) || 'kb-1',
      content: scrub(picked.content),
      metadata,
    };
  });

  const catalogue = (tablesIn.tenant_catalogue || []).map((row, i) => {
    const picked = pickAllowlisted(row, ALLOWLIST.tenant_catalogue, droppedColumns);
    return {
      id: `cat-${i + 1}`,
      tenant_id: fixtureId,
      ...picked,
      title: scrub(picked.title),
      source_url: fixtureUrl(picked.source_url, fixtureId),
    };
  });

  const capability = dump?.capability ?? null;
  if (capability !== null
    && (typeof capability !== 'object' || capability.version !== 1
      || !capability.config?.vertical || !capability.config?.tools)) {
    throw new Error('capability must be stored CapabilityConfig {version:1, config}');
  }

  const snapshot = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    fixtureId,
    sourceDeployCommit,
    exportedAt,
    hardShapes: [...(dump?.hardShapes || [])].sort(),
    tenant: { id: fixtureId, slug: fixtureId, ...tenant },
    capability,
    tables: {
      knowledge_bases: knowledgeBases,
      kb_documents: kbDocuments,
      kb_chunks: kbChunks,
      tenant_catalogue: catalogue,
    },
    counts: {
      knowledge_bases: knowledgeBases.length,
      kb_documents: kbDocuments.length,
      kb_chunks: kbChunks.length,
      tenant_catalogue: catalogue.length,
    },
    exportReport: {
      droppedTables,
      droppedColumns: [...droppedColumns].sort(),
      redactions,
    },
  };
  snapshot.contentHash = snapshotContentHash(snapshot);
  const errors = validateSnapshot(snapshot);
  if (errors.length) throw new Error(`snapshot invalid: ${errors.join('; ')}`);
  return snapshot;
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

/**
 * Validate a snapshot: stamps present, hash matches, no forbidden
 * key anywhere, no non-fixture email, counts honest. Returns errors.
 */
export function validateSnapshot(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== 'object') return ['not an object'];
  if (snapshot.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) errors.push('schemaVersion');
  if (!/^fixture-[a-z0-9-]+$/.test(snapshot.fixtureId || '')) errors.push('fixtureId');
  if (!snapshot.sourceDeployCommit) errors.push('sourceDeployCommit stamp missing');
  if (!snapshot.exportedAt) errors.push('exportedAt stamp missing');
  if (snapshot.contentHash !== snapshotContentHash(snapshot)) {
    errors.push('contentHash mismatch');
  }
  for (const [table, rows] of Object.entries(snapshot.tables || {})) {
    if (!(table in ALLOWLIST)) errors.push(`non-allowlisted table ${table}`);
    if (snapshot.counts?.[table] !== rows.length) {
      errors.push(`counts.${table} dishonest`);
    }
    for (const row of rows) {
      if (row.tenant_id !== snapshot.fixtureId) {
        errors.push(`${table} row tenant_id not fixture id`);
        break;
      }
    }
  }
  const walk = (value, path) => {
    if (Array.isArray(value)) return value.forEach((v, i) => walk(v, `${path}[${i}]`));
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (FORBIDDEN_KEY.test(k) && k !== 'exportReport' && k !== 'approved_by_owner') {
          errors.push(`forbidden key ${path}.${k}`);
        }
        walk(v, `${path}.${k}`);
      }
      return;
    }
    if (typeof value === 'string') {
      const emails = value.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
      for (const email of emails) {
        if (!email.endsWith('@fixture.example')) {
          errors.push(`non-fixture email at ${path}`);
        }
      }
      if (/\bsk-[A-Za-z0-9_-]{8,}\b/.test(value)) errors.push(`secret shape at ${path}`);
    }
  };
  walk(snapshot, '$');
  return errors;
}

/** Hard shapes every fixture set must cover (spec §6.3). */
export const REQUIRED_HARD_SHAPES = [
  'marketing-duplicate-title',
  'fragment-title',
  'description-only-pack-price',
  'conflicting-plan-ladders',
  'stale-sale-wording',
  'variantless-duplicate-beside-sized',
  'bare-dollar-price',
  'range-headline',
];

export function hardShapeCoverage(snapshots) {
  const covered = new Set(snapshots.flatMap((s) => s.hardShapes || []));
  return {
    covered: [...covered].sort(),
    missing: REQUIRED_HARD_SHAPES.filter((s) => !covered.has(s)),
  };
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const input = arg('--in');
  if (!input) {
    console.error('usage: exporter.mjs --in dump.json --fixture-id fixture-x --commit <sha> --exported-at <date> [--out file.json]');
    return 3;
  }
  const dump = JSON.parse(readFileSync(input, 'utf8'));
  const snapshot = buildSnapshot(dump, {
    fixtureId: arg('--fixture-id') || dump.fixtureId,
    sourceDeployCommit: arg('--commit'),
    exportedAt: arg('--exported-at'),
  });
  const json = `${JSON.stringify(snapshot, null, 2)}\n`;
  if (arg('--out')) writeFileSync(arg('--out'), json);
  else process.stdout.write(json);
  console.error(
    `${snapshot.fixtureId}: chunks=${snapshot.counts.kb_chunks} `
    + `catalogue=${snapshot.counts.tenant_catalogue} `
    + `droppedTables=[${snapshot.exportReport.droppedTables.join(',')}] `
    + `redactions=${snapshot.exportReport.redactions} hash=${snapshot.contentHash.slice(0, 12)}`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
