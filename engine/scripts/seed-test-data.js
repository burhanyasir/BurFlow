/**
 * Seed script — creates a demo tenant, owner user, widget config, and API key
 * in the runtime database (same data directory the saas-api server uses).
 *
 * Usage:
 *   NODE_ENV=development npm run seed
 *   DATABASE_PATH=/path/to/saas.db NODE_ENV=development npm run seed
 *   SEED_EMAIL=dev@example.com SEED_PASSWORD=<choose-a-password> NODE_ENV=development npm run seed
 *
 * SEED_PASSWORD is required (no default credential) and seeding is
 * refused outside an explicit development/test NODE_ENV (unset/typo'd
 * NODE_ENV fails closed — see seed-guard.js).
 *
 * Idempotent: existing demo user is skipped, remaining records are created.
 */
const { seedRefusalReason } = require('./seed-guard');
const refusal = seedRefusalReason();
if (refusal) {
  console.error(refusal);
  process.exit(1);
}
const path = require('path');
const fs = require('fs');
const { createDatabase, UserRepository, TenantRepository, ApiKeyRepository, WidgetConfigRepository, TopicResponseTemplateRepository } = require('@conversation-engine/saas-core');

const ENGINE_ROOT = path.join(__dirname, '..');
// Mirror resolveDatabasePath (core-types env-values, ops0032):
// blank = unset fall-through, padding/one quote pair stripped,
// control-char junk ignored — a whitespace DATABASE_PATH must not
// shadow DB_PATH into a fresh empty DB.
const resolveEnvPath = (raw, fallback) => {
  let v = (raw || '').trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1).trim();
  return !v || /[\0\r\n]/.test(v) ? fallback : v;
};
const DB_PATH = resolveEnvPath(process.env.DATABASE_PATH,
  resolveEnvPath(process.env.DB_PATH, path.join(ENGINE_ROOT, 'data', 'saas.db')));
const DEMO_EMAIL = process.env.SEED_EMAIL || 'demo@burflow.ai';
const DEMO_PASSWORD = process.env.SEED_PASSWORD;
const DEMO_COMPANY = process.env.SEED_COMPANY || 'Demo Company';

if (!DEMO_PASSWORD) {
  console.error('SEED_PASSWORD env var is required (no default demo credential).');
  process.exit(1);
}

function main() {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = createDatabase(DB_PATH);

  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const apiKeyRepo = new ApiKeyRepository(db);
  const widgetRepo = new WidgetConfigRepository(db);
  const topicRepo = new TopicResponseTemplateRepository(db);

  let user = userRepo.findByEmail(DEMO_EMAIL);
  if (!user) {
    user = userRepo.create({ email: DEMO_EMAIL, password: DEMO_PASSWORD, name: 'Demo User' });
  }

  let tenant = tenantRepo.findByOwner(user.id)[0];
  if (!tenant) {
    tenant = tenantRepo.create({ name: DEMO_COMPANY, ownerId: user.id });
  }

  const created = apiKeyRepo.create(tenant.id, 'Seed API key', 'end-user');
const widget = widgetRepo.upsert(tenant.id, {
    primaryColor: '#8A1538',
    companyName: DEMO_COMPANY,
    greeting: `👋 Hey there! I'm the ${DEMO_COMPANY} assistant. Ask me anything about pricing or products!`,
    theme: 'light',
    position: 'bottom-right',
    autoOpen: false,
    autoOpenDelay: 3,
    starterOptions: ['Show me pricing', 'How does it work?', 'Book a demo'],
  });
  topicRepo.upsert(tenant.id, 'pricing', 1, 'Our pricing starts at $29/mo on the Starter plan. Would you like me to walk through the plans?');

  console.log('✅ Seed complete');
  console.log('──────────────────────────────────────');
  console.log(`Database : ${DB_PATH}`);
  console.log(`Tenant   : ${tenant.name} (${tenant.slug}) [${tenant.id}]`);
  console.log(`Email    : ${DEMO_EMAIL}`);
  console.log(`API Key  : ${created.key}`);
  console.log(`Widget   : ${widget.theme} theme, primary color ${widget.primaryColor}, starter options seeded`);
  console.log('──────────────────────────────────────');

  db.close();
}

try {
  main();
} catch (err) {
  console.error('Seeding failed:', err);
  process.exit(1);
}