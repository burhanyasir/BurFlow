import { describe, expect, it } from 'vitest';
import { localFallbackAnswer } from '../local-fallback';

// Brain40: when the chat request fails, arithmetic/greeting/ack
// turns are answered locally instead of the unavailable bubble
// (Burhan live 2026-12-21: typed "2+2" and "Right").
describe('widget local fallback (brain40)', () => {
  it('answers arithmetic locally', () => {
    expect(localFallbackAnswer('2+2')).toMatch(/2 \+ 2 = 4/);
    expect(localFallbackAnswer('what is 15 x 3?')).toMatch(/= 45/);
    expect(localFallbackAnswer('5/0')).toMatch(/divide by zero/);
  });
  it('answers acknowledgement, greeting and thanks locally', () => {
    expect(localFallbackAnswer('Right')).toMatch(/Got it/);
    expect(localFallbackAnswer('hello')).toMatch(/Great to meet you/);
    expect(localFallbackAnswer('thanks')).toMatch(/welcome/i);
    expect(localFallbackAnswer('theek hai')).toMatch(/Ji bilkul/);
  });
  it('returns null for real questions so honest retry copy shows', () => {
    expect(localFallbackAnswer('vest ki price kya hai')).toBeNull();
    expect(localFallbackAnswer('what is the capital of France?')).toBeNull();
    expect(localFallbackAnswer('21-12-2026')).toBeNull();
    expect(localFallbackAnswer('')).toBeNull();
  });
});
