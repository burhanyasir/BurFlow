/**
 * Ops 0253: the follow-up / ROI email flood ceilings (security77)
 * answered 429 with a code but no wait — the limiter
 * (makeRecipientEmailBudget) returned a bare boolean, so neither
 * retryAfterSeconds in the body nor a Retry-After header could be
 * sent. Every other 429 (RATE_LIMITED ops2253, budget 429s
 * ops2353, EVENT_STREAM_LIMIT) carries the wait; these two left
 * the dashboard guessing "try again later" against a 1h
 * per-recipient / 15min global sliding window — immediate retries
 * into a window that may stay closed for an hour.
 *
 * The wait is exactly computable from the sliding windows: when a
 * claim is refused, enough old entries must expire to admit it.
 * Claim functions now report that wait; routes carry it in body +
 * header, agreeing.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as emailModule from '../services/email';

const claimFollowup = (emailModule as any).claimFollowupEmail as
  ((recipient: string, nowMs?: number) => { ok: boolean; retryAfterSeconds?: number }) | undefined;
const claimRoi = (emailModule as any).claimRoiEmail as
  ((recipients: string[], nowMs?: number) => { ok: boolean; retryAfterSeconds?: number }) | undefined;

describe('follow-up email budget wait (ops0253)', () => {
  const t0 = 1_800_000_000_000;

  it('per-recipient refusal reports seconds until the oldest send leaves the 1h window', () => {
    expect(typeof claimFollowup).toBe('function');
    const victim = 'ops0253-followup-victim@synthetic.example';
    // 10 sends (the per-recipient cap), one a minute.
    for (let i = 0; i < 10; i++) {
      expect(claimFollowup!(victim, t0 + i * 60_000)).toEqual({ ok: true });
    }
    // 10 minutes in: the first send expires at t0+3600s, so the
    // wait is exactly 3000s — not a guess, not "later".
    expect(claimFollowup!(victim, t0 + 600_000))
      .toEqual({ ok: false, retryAfterSeconds: 3000 });
    // A refused claim consumes nothing: a different recipient is
    // still admitted.
    expect(claimFollowup!('ops0253-followup-other@synthetic.example', t0 + 600_000))
      .toEqual({ ok: true });
  });

  it('global refusal reports seconds until a global slot frees', () => {
    // 11 global slots used above; fill the remaining 109 of the
    // 120/15min global window with distinct recipients.
    for (let i = 0; i < 109; i++) {
      expect(claimFollowup!(`ops0253-followup-fill-${i}@synthetic.example`, t0 + 600_000).ok)
        .toBe(true);
    }
    // Fresh recipient, global full: oldest global send (t0) leaves
    // the 15min window at t0+900s; claiming at t0+660s waits 240s.
    expect(claimFollowup!('ops0253-followup-fresh@synthetic.example', t0 + 660_000))
      .toEqual({ ok: false, retryAfterSeconds: 240 });
  });
});

describe('ROI email budget wait (ops0253)', () => {
  const t1 = 1_800_100_000_000;

  it('list refusal reports the longest wait and claims nothing for the rest', () => {
    expect(typeof claimRoi).toBe('function');
    const capped = 'ops0253-roi-capped@synthetic.example';
    // 20 sends (the per-recipient cap), one every 30s.
    for (let i = 0; i < 20; i++) {
      expect(claimRoi!([capped], t1 + i * 30_000)).toEqual({ ok: true });
    }
    const fresh = 'ops0253-roi-fresh@synthetic.example';
    // 10 minutes in, capped recipient frees at t1+3600s: 3000s.
    expect(claimRoi!([capped, fresh], t1 + 600_000))
      .toEqual({ ok: false, retryAfterSeconds: 3000 });
    // All-or-nothing preserved: the fresh recipient was not burned
    // by the refused list and can still be mailed alone.
    expect(claimRoi!([fresh], t1 + 600_000)).toEqual({ ok: true });
  });

  it('global list refusal waits until enough slots free for the whole list', () => {
    // 21 global slots used above; fill to 239 of 240.
    for (let i = 0; i < 218; i++) {
      expect(claimRoi!([`ops0253-roi-fill-${i}@synthetic.example`], t1 + 600_000).ok)
        .toBe(true);
    }
    // A 2-recipient list needs 2 slots, only 1 free: wait until
    // the oldest global send (t1) leaves the 15min window.
    expect(claimRoi!([
      'ops0253-roi-pair-a@synthetic.example',
      'ops0253-roi-pair-b@synthetic.example',
    ], t1 + 660_000)).toEqual({ ok: false, retryAfterSeconds: 240 });
  });
});

describe('route 429 bodies carry the wait (ops0253)', () => {
  const src = readFileSync(join(__dirname, '..', 'routes', 'copilot-autopilot.ts'), 'utf8');

  it('follow-up 429: retryAfterSeconds in body + Retry-After header', () => {
    const at = src.indexOf("code: 'followup_email_rate_limited'");
    expect(at).toBeGreaterThan(-1);
    const around = src.slice(Math.max(0, at - 600), at + 200);
    expect(around).toContain('retryAfterSeconds');
    expect(around).toContain("setHeader('Retry-After'");
  });

  it('ROI 429: retryAfterSeconds in body + Retry-After header', () => {
    const at = src.indexOf("code: 'roi_email_rate_limited'");
    expect(at).toBeGreaterThan(-1);
    const around = src.slice(Math.max(0, at - 600), at + 200);
    expect(around).toContain('retryAfterSeconds');
    expect(around).toContain("setHeader('Retry-After'");
  });
});
