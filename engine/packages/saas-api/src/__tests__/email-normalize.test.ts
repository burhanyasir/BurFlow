import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createDatabase, UserRepository } from '@conversation-engine/saas-core';
import type Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';

const TEST_DB = join(__dirname, '__test_email_normalize__.db');
let db: Database.Database;
let userRepo: UserRepository;

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('email normalization (audit: duplicate accounts)', () => {
  it('stores email trimmed + lowercased on create', () => {
    const user = userRepo.create({ email: '  Mixed.Case@Example.COM ', name: 'Mixed', password: 'password-123' });
    expect(user.email).toBe('mixed.case@example.com');
  });

  it('findByEmail matches any case (Google lowercases, signup may not)', () => {
    expect(userRepo.findByEmail('MIXED.CASE@EXAMPLE.COM')?.email).toBe('mixed.case@example.com');
    expect(userRepo.findByEmail(' mixed.case@example.com ')?.email).toBe('mixed.case@example.com');
  });

  it('findByEmail matches legacy mixed-case rows', () => {
    db.prepare(
      "INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES ('legacy1', 'Legacy@Example.com', 'x', 'Legacy', '2026-01-01', '2026-01-01')",
    ).run();
    expect(userRepo.findByEmail('legacy@example.com')?.id).toBe('legacy1');
  });
});
