import { describe, it, expect } from 'vitest';
import {
  buildTurnTrace,
  emitTurnTrace,
  extractClaimLedger,
  hashTraceVersion,
  inferTurnRoute,
  isTurnTraceEnabled,
  type TurnTraceInput,
} from '../utils/turn-trace';

/**
 * Phase 0 turn trace (2027-01-01): flag-gated structured per-turn
 * JSON line. Off must be a strict no-op; on must emit exactly one
 * valid JSON line carrying the claim ledger, with no visitor text,
 * session/conversation ids, or tokenised URLs.
 */

const baseInput: TurnTraceInput = {
  turnId: '1735689600000-abc123',
  tenantSlug: 'burhan-s-organization-9ee3ad',
  startedAtMs: 1_735_689_600_000,
  endedAtMs: 1_735_689_602_500,
  preBrainMs: 300,
  pipelineMs: 2_200,
  strategy: 'sales',
  pipelineRan: true,
  kbVersionHash: hashTraceVersion('kb v1'),
  promptVersionHash: hashTraceVersion('prompt v1'),
  answerText:
    'The cooling vest is A$59.95, or 2 for A$99.95 with free shipping. '
    + 'Order here: https://wagbreeze.store/products/vest?token=secret123#frag '
    + 'Delivery takes 3-5 business days, 30-day wrong-size exchange.',
  productCardCount: 1,
};

describe('phase0 turn trace flag', () => {
  it('is off by default and for non-enabling values', () => {
    expect(isTurnTraceEnabled({})).toBe(false);
    expect(isTurnTraceEnabled({ BURFLOW_TURN_TRACE: '0' })).toBe(false);
    expect(isTurnTraceEnabled({ BURFLOW_TURN_TRACE: 'yes' })).toBe(false);
    expect(isTurnTraceEnabled({ BURFLOW_TURN_TRACE: '1' })).toBe(true);
    expect(isTurnTraceEnabled({ BURFLOW_TURN_TRACE: 'true' })).toBe(true);
  });

  it('off = strict no-op: sink never called, returns false', () => {
    const lines: string[] = [];
    const emitted = emitTurnTrace(baseInput, {
      env: {},
      sink: (line) => lines.push(line),
    });
    expect(emitted).toBe(false);
    expect(lines).toEqual([]);
  });

  it('a throwing sink never breaks the turn', () => {
    const emitted = emitTurnTrace(baseInput, {
      env: { BURFLOW_TURN_TRACE: '1' },
      sink: () => { throw new Error('log pipe closed'); },
    });
    expect(emitted).toBe(false);
  });
});

describe('phase0 turn trace record', () => {
  it('on = exactly one valid JSON line with claim ledger', () => {
    const lines: string[] = [];
    const emitted = emitTurnTrace(baseInput, {
      env: { BURFLOW_TURN_TRACE: '1' },
      sink: (line) => lines.push(line),
    });
    expect(emitted).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('\n');

    const record = JSON.parse(lines[0]);
    expect(record.event).toBe('burflow_turn_trace');
    expect(record.v).toBe(1);
    expect(record.turnId).toBe(baseInput.turnId);
    expect(record.tenantSlug).toBe('burhan-s-organization-9ee3ad');
    expect(record.route).toBe('llm');
    expect(record.strategy).toBe('sales');
    expect(record.latencyMs).toEqual({ total: 2_500, preBrain: 300, pipeline: 2_200 });
    expect(record.kbVersionHash).toMatch(/^[a-f0-9]{16}$/);
    expect(record.promptVersionHash).toMatch(/^[a-f0-9]{16}$/);
    expect(record.productCardCount).toBe(1);
    expect(record.claims.prices).toEqual(['A$59.95', 'A$99.95']);
    expect(record.claims.links).toEqual(['https://wagbreeze.store/products/vest']);
    expect(record.claims.numerals).toContain('2');
    expect(record.claims.numerals).toContain('3');
    expect(record.claims.numerals).toContain('30');
    // Price amounts are not double-counted as numerals.
    expect(record.claims.numerals).not.toContain('59.95');
    expect(record.outcome).toEqual({ unavailable: false, decline: false, fallback: false });
  });

  it('never leaks answer text, tokens, or ids into the line', () => {
    const lines: string[] = [];
    emitTurnTrace(baseInput, {
      env: { BURFLOW_TURN_TRACE: '1' },
      sink: (line) => lines.push(line),
    });
    expect(lines[0]).not.toContain('cooling vest is');
    expect(lines[0]).not.toContain('secret123');
    expect(lines[0]).not.toContain('token=');
    expect(lines[0]).not.toContain('session');
    expect(lines[0]).not.toContain('conversationId');
  });

  it('drops a non-slug tenant value to null instead of logging it raw', () => {
    const record = buildTurnTrace({
      ...baseInput,
      tenantSlug: 'evil slug with spaces; DROP',
    });
    expect(record.tenantSlug).toBeNull();
  });

  it('flags unavailable + fallback on the honest fallback answer', () => {
    const record = buildTurnTrace({
      ...baseInput,
      strategy: 'deadline_fallback',
      isFallback: true,
      answerText: "I couldn't check that just now — please try again in a moment.",
    });
    expect(record.route).toBe('timeout');
    expect(record.outcome.unavailable).toBe(true);
    expect(record.outcome.fallback).toBe(true);
  });

  it('flags a decline answer', () => {
    const record = buildTurnTrace({
      ...baseInput,
      answerText: "Sorry, we don't offer anaesthesia and that is not listed here.",
    });
    expect(record.outcome.decline).toBe(true);
    expect(record.outcome.unavailable).toBe(false);
  });
});

describe('phase0 turn trace route inference', () => {
  it('classifies intercept / deterministic / fallback / unknown', () => {
    expect(inferTurnRoute({ strategy: 'crisis_redirect' })).toBe('intercept');
    expect(inferTurnRoute({ strategy: 'emergency_redirect' })).toBe('intercept');
    expect(inferTurnRoute({ strategy: 'order_status' })).toBe('deterministic');
    expect(inferTurnRoute({ strategy: 'quiz_complete' })).toBe('deterministic');
    expect(inferTurnRoute({ strategy: 'db_record' })).toBe('deterministic');
    expect(inferTurnRoute({ strategy: 'error_fallback', isFallback: true })).toBe('fallback');
    expect(inferTurnRoute({ strategy: 'sales', pipelineRan: true })).toBe('llm');
    expect(inferTurnRoute({ strategy: 'mystery' })).toBe('unknown');
    expect(inferTurnRoute({})).toBe('unknown');
  });
});

describe('phase0 claim ledger extraction', () => {
  it('dedupes, caps, and strips link query/fragment', () => {
    const ledger = extractClaimLedger(
      'A$59.95 and again A$59.95. See https://example.com/a?x=1 and '
      + 'https://example.com/a?y=2. 20% off, 20% off.',
    );
    expect(ledger.prices).toEqual(['A$59.95']);
    expect(ledger.links).toEqual(['https://example.com/a']);
    expect(ledger.numerals).toEqual(['20%']);
  });

  it('handles empty / non-string answers', () => {
    expect(extractClaimLedger('')).toEqual({ prices: [], numerals: [], links: [] });
    expect(extractClaimLedger(undefined as unknown as string))
      .toEqual({ prices: [], numerals: [], links: [] });
  });

  it('version hash is stable and content-sensitive', () => {
    expect(hashTraceVersion('kb v1')).toBe(hashTraceVersion('kb v1'));
    expect(hashTraceVersion('kb v1')).not.toBe(hashTraceVersion('kb v2'));
    expect(hashTraceVersion('')).toBeNull();
    expect(hashTraceVersion(undefined)).toBeNull();
  });
});
