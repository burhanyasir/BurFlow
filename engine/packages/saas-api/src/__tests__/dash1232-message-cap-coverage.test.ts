import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  messagesByConversationChunked,
  messagesByConversationChunkedWithCoverage,
} from '../services/conversation-scan';

/**
 * dash1232 — per-conversation 500-message cap honesty.
 * Analytics/insights aggregates load only the first 500 messages
 * of each scanned chat; a longer chat's later messages silently
 * counted for nothing and no payload field said so. The loader
 * now probes limit+1, trims back to the limit (aggregates see
 * exactly the same window as before), and reports how many
 * scanned chats were capped so the dashboard can say so.
 */
function fakeRepo(counts: Record<string, number>) {
  const calls: { ids: string[]; limit: number; tenantId?: string }[] = [];
  return {
    calls,
    listByConversations(ids: string[], limit = 500, tenantId?: string) {
      calls.push({ ids: [...ids], limit, tenantId });
      const out = new Map<string, any[]>();
      for (const id of ids.slice(0, 500)) {
        const n = Math.min(counts[id] ?? 0, limit);
        if (n > 0) out.set(id, Array.from({ length: n }, (_, i) => ({ id: `${id}-${i}` })));
      }
      return out;
    },
  };
}

describe('dash1232 message-cap coverage', () => {
  it('chat past the cap is counted, window trimmed to the limit', () => {
    const repo = fakeRepo({ a: 900, b: 3 });
    const { messages, messageCappedConversations, perConversationMessageLimit } =
      messagesByConversationChunkedWithCoverage(repo as any, ['a', 'b'], 500, 't1');
    expect(messageCappedConversations).toBe(1);
    expect(perConversationMessageLimit).toBe(500);
    expect(messages.get('a')).toHaveLength(500);
    expect(messages.get('b')).toHaveLength(3);
    // Probe asks for limit+1, tenant scope preserved.
    expect(repo.calls[0].limit).toBe(501);
    expect(repo.calls[0].tenantId).toBe('t1');
  });

  it('exactly at the cap is complete, not capped', () => {
    const repo = fakeRepo({ a: 500, b: 501 });
    const { messages, messageCappedConversations } =
      messagesByConversationChunkedWithCoverage(repo as any, ['a', 'b'], 500, 't1');
    expect(messageCappedConversations).toBe(1);
    expect(messages.get('a')).toHaveLength(500);
    expect(messages.get('b')).toHaveLength(500);
  });

  it('no capped chats reports zero; empty set too', () => {
    const repo = fakeRepo({ a: 2 });
    expect(messagesByConversationChunkedWithCoverage(repo as any, ['a'], 500, 't1')
      .messageCappedConversations).toBe(0);
    expect(messagesByConversationChunkedWithCoverage(repo as any, [], 500, 't1')
      .messageCappedConversations).toBe(0);
  });

  it('capped count sums across 500-id chunks', () => {
    const ids = Array.from({ length: 501 }, (_, i) => `c${i}`);
    const repo = fakeRepo({ c0: 999, c500: 999 });
    const { messageCappedConversations } =
      messagesByConversationChunkedWithCoverage(repo as any, ids, 500, 't1');
    expect(messageCappedConversations).toBe(2);
    expect(repo.calls).toHaveLength(2);
  });

  it('legacy wrapper returns the same trimmed window', () => {
    const repo = fakeRepo({ a: 900 });
    expect(messagesByConversationChunked(repo as any, ['a'], 500, 't1').get('a')).toHaveLength(500);
  });

  it('wiring: analytics + insights payloads ship the capped fields', () => {
    const admin = readFileSync(join(__dirname, '../routes/admin.ts'), 'utf8');
    const activation = readFileSync(join(__dirname, '../routes/admin-activation.ts'), 'utf8');
    expect(admin).toContain('messageCappedConversations');
    expect(admin).toContain('perConversationMessageLimit');
    // overview + trend both ship it (listRecentEntries carries it out)
    expect(activation.match(/messageCappedConversations/g)?.length).toBeGreaterThanOrEqual(3);
    expect(activation).toContain('perConversationMessageLimit');
  });
});
