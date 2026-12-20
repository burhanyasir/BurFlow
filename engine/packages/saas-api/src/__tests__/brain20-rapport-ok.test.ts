import { describe, it, expect } from 'vitest';
import { processRapportRepair, createInitialState } from '../orchestrator';

// Brain20 (2026-12-20 live b109bbc): "ok" in a fresh homepage
// session got the "Great to meet you" greeting from this rapport
// layer, pre-empting the brain's acknowledgement (brain19 fixed
// the brain only). Ack words are acknowledgements on every turn;
// greeting words still greet.
const policy = { qualification: {}, cta: {}, smallTalk: {}, trustBuilding: {} } as any;
let n = 0;
const state = (turnCount = 0) => {
  const c = createInitialState(`brain20-${++n}`, 'tenant', policy);
  c.turnCount = turnCount;
  return c;
};

describe('brain20: ok is an ack, not a fresh greeting', () => {
  it.each(['ok', 'okay', 'alright', 'cool', 'great', 'nice'])(
    '"%s" fresh session: acknowledgement, never Great to meet you', (m) => {
      const r = processRapportRepair(m, state(0));
      expect(r.handled).toBe(true);
      expect(r.response).not.toMatch(/Great to meet you/i);
      expect(r.response).toMatch(/got it|what else|what would you like/i);
    });
  it.each(['hello', 'hi', 'hey', 'salaam'])(
    'greeting "%s" still greets on turn 0', (m) => {
      const r = processRapportRepair(m, state(0));
      expect(r.handled).toBe(true);
      expect(r.response).toMatch(/Hi|help you/i);
    });
  it('yes/no mid-conversation still pass to the brain (booking confirm)', () => {
    expect(processRapportRepair('yes', state(2)).handled).toBe(false);
    expect(processRapportRepair('no', state(2)).handled).toBe(false);
  });
  it('filler well/hmm unchanged', () => {
    for (const m of ['Well', 'hmm']) {
      const r = processRapportRepair(m, state(0));
      expect(r.handled).toBe(true);
      expect(r.response).not.toMatch(/unavailable/i);
    }
  });
});
