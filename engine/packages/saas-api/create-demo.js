/**
 * Local-dev demo seed: creates a demo user + tenant in ./data/saas.db.
 *
 * Security: refused outside an explicit development/test NODE_ENV
 * (unset/typo'd NODE_ENV fails closed, matching the API guards) and
 * requires an operator-supplied password — no default demo credential.
 * Usage: SEED_PASSWORD=<choose-a-password> node create-demo.js
 *        (optional SEED_EMAIL, defaults to demo@example.com)
 */
if (!['development', 'test'].includes((process.env.NODE_ENV || '').trim().toLowerCase())) {
  console.error('Refusing to seed demo data outside development. Set NODE_ENV=development.');
  process.exit(1);
}
const seedPassword = process.env.SEED_PASSWORD;
if (!seedPassword) {
  console.error('SEED_PASSWORD env var is required (no default demo credential).');
  process.exit(1);
}
const seedEmail = process.env.SEED_EMAIL || 'demo@example.com';

const Database = require('better-sqlite3');
const { hashPassword } = require('@conversation-engine/saas-core');
const db = new Database('./data/saas.db');

// Create user (bcrypt hash via saas-core, matching the login path)
const userId = 'user-' + Date.now();
db.prepare(`INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).run(userId, seedEmail, hashPassword(seedPassword), 'Demo User', new Date().toISOString(), new Date().toISOString());
console.log('Created user:', userId);

// Create tenant
const tenantId = 'tenant-' + Date.now();
db.prepare(`INSERT INTO tenants (id, name, slug, owner_id, plan, subscription_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(tenantId, 'Demo Tenant', 'demo-tenant', userId, 'free', 'active', new Date().toISOString(), new Date().toISOString());
console.log('Created tenant:', tenantId);
