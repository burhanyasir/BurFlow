import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createDatabase } from '../db/database';
import { ConversationRepository } from '../db/repositories';

/**
 * Storage-bound sweep (2026-12-25 12:32 PKT, security54):
 * conversation metadata arrays. security52 capped session tags (20)
 * and notes (200) only in the admin routes; the repository choke
 * point (ConversationRepository.updateSessionMeta) stored whatever
 * array it was handed, so any other/future caller — or a legacy
 * bloated row re-saved — could grow one conversation row without
 * limit (tags/notes JSON is parsed on every dashboard list/read).
 * Same class/pattern as security52 (route caps) and security53
 * (lead bookingRequests cap at the repository).
 *
 * Fix contract: stored tags capped at 20 entries of at most 50
 * chars, stored notes capped at the newest 200 with content at
 * most 4000 chars — the exact route limits — enforced in
 * updateSessionMeta so no caller can bypass them. Small arrays
 * byte-unchanged; caller arrays never mutated.
 */
describe('conversation tags/notes storage bound (security54)', () => {
  const TEST_DB = join(__dirname, '__security54_conv_bound_1232_test__.db');
  let db: Database.Database;
  let repo: ConversationRepository;
  const tenantId = 'tenant-conv-bound';

  const note = (n: number, content = `note ${n}`) => ({
    id: `note-${n}`, authorId: 'u-bound', authorName: 'Owner',
    content, createdAt: new Date(Date.now() + n * 1000).toISOString(),
  });
  const newConv = (sessionId: string) => repo.create(tenantId, sessionId);

  beforeAll(() => {
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB);
    repo = new ConversationRepository(db);
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO users (id, email, password_hash, name, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)",
    ).run('u-bound', 'owner@conv-bound.test', 'hash', 'Owner', now, now);
    db.prepare(
      "INSERT INTO tenants (id, name, slug, owner_id, plan, subscription_status, settings, created_at, updated_at) VALUES (?, ?, ?, ?, 'free', 'active', '{}', ?, ?)",
    ).run(tenantId, 'Bound Co', 'slug-conv-bound', 'u-bound', now, now);
  });

  afterAll(() => {
    try { db.close(); } catch { /* already closed */ }
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  it('a huge tags array written directly via the repository is capped at 20', () => {
    const conv = newConv('tags-session');
    const huge = Array.from({ length: 5000 }, (_, i) => `tag-${i + 1}`);
    const updated = repo.updateSessionMeta(conv.id, { tags: huge });
    expect(updated!.tags!.length).toBeLessThanOrEqual(20);
    expect(repo.findById(conv.id)!.tags!.length).toBeLessThanOrEqual(20);
    // Caller array is never mutated by the bound.
    expect(huge.length).toBe(5000);
  });

  it('oversized individual tags are truncated to the 50-char route limit', () => {
    const conv = newConv('long-tag-session');
    const updated = repo.updateSessionMeta(conv.id, { tags: ['x'.repeat(5000), 'ok'] });
    expect(updated!.tags![0].length).toBeLessThanOrEqual(50);
    expect(updated!.tags![1]).toBe('ok');
  });

  it('appended notes cannot grow the row forever: newest 200 kept', () => {
    const conv = newConv('notes-session');
    // Mirror the admin route append pattern: [...prior, note].
    let prior: any[] = [];
    for (let n = 1; n <= 350; n++) {
      const updated = repo.updateSessionMeta(conv.id, { notes: [...prior, note(n)] });
      prior = updated!.notes!;
    }
    const stored = repo.findById(conv.id)!.notes!;
    expect(stored.length).toBeLessThanOrEqual(200);
    expect(stored[stored.length - 1].id).toBe('note-350');
    expect(stored.some((x: any) => x.id === 'note-1')).toBe(false);
  });

  it('a single huge notes array and oversized note content are bounded', () => {
    const conv = newConv('huge-notes-session');
    const huge = Array.from({ length: 1000 }, (_, i) => note(i + 1));
    huge.push(note(1001, 'y'.repeat(50_000)));
    const updated = repo.updateSessionMeta(conv.id, { notes: huge as any });
    expect(updated!.notes!.length).toBeLessThanOrEqual(200);
    const last = updated!.notes![updated!.notes!.length - 1];
    expect(last.id).toBe('note-1001');
    expect(last.content.length).toBeLessThanOrEqual(4000);
    expect(huge.length).toBe(1001);
  });

  it('legacy bloated row shrinks when tags/notes are next written', () => {
    const conv = newConv('legacy-session');
    db.prepare('UPDATE conversations SET tags = ?, notes = ? WHERE id = ?').run(
      JSON.stringify(Array.from({ length: 3000 }, (_, i) => `legacy-${i}`)),
      JSON.stringify(Array.from({ length: 900 }, (_, i) => note(i + 1))),
      conv.id,
    );
    const bloated = repo.findById(conv.id)!;
    const updated = repo.updateSessionMeta(conv.id, {
      tags: bloated.tags, notes: bloated.notes,
    });
    expect(updated!.tags!.length).toBeLessThanOrEqual(20);
    expect(updated!.notes!.length).toBeLessThanOrEqual(200);
    expect(updated!.notes![updated!.notes!.length - 1].id).toBe('note-900');
  });

  it('small tags/notes and other meta fields are unchanged', () => {
    const conv = newConv('small-session');
    const tags = ['vip', 'follow-up'];
    const notes = [note(1), note(2)];
    const updated = repo.updateSessionMeta(conv.id, { tags, notes: notes as any, flagged: true });
    expect(updated!.tags).toEqual(tags);
    expect(updated!.notes).toEqual(notes);
    expect(updated!.flagged).toBe(true);
    // Meta-only update must not wipe stored tags/notes.
    const again = repo.updateSessionMeta(conv.id, { archived: true });
    expect(again!.tags).toEqual(tags);
    expect(again!.notes).toEqual(notes);
    expect(again!.archived).toBe(true);
  });
});
