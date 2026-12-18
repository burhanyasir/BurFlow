import { describe, it, expect } from 'vitest';
import { processRapportRepair, createInitialState } from '../orchestrator';

// Gate A (2026-12-18): typed free-text greetings/fillers must answer
// instantly like chips — never retrieval dump, never unavailable.
const policy = { qualification: {}, cta: {}, smallTalk: {}, trustBuilding: {} } as any;
let n = 0;
const state = (turnCount = 0) => {
  const c = createInitialState(`gatea-${++n}`, 'tenant', policy);
  c.turnCount = turnCount;
  return c;
};

describe('Gate A greeting/filler free-text', () => {
  it.each(['Yo', 'yooo', 'Hi', 'hiii', 'heyyy', 'helloo', 'salaam', 'assalamualaikum', 'wassup'])(
    '"%s" handled as greeting on turn 0 and later turns', (m) => {
      for (const turn of [0, 3]) {
        const r = processRapportRepair(m, state(turn));
        expect(r.handled).toBe(true);
        expect(r.response).not.toMatch(/unavailable/i);
        expect(r.response.length).toBeGreaterThan(5);
      }
    });
  it.each(['Well', 'hmm', 'um'])('filler "%s" handled any turn, no dump', (m) => {
    for (const turn of [0, 2]) {
      const r = processRapportRepair(m, state(turn));
      expect(r.handled).toBe(true);
      expect(r.response).not.toMatch(/A\$|pairs well|unavailable/i);
    }
  });
  it('affirmation opener handled; mid-conversation passes to brain (booking confirm)', () => {
    expect(processRapportRepair('ok', state(0)).handled).toBe(true);
    expect(processRapportRepair('yes', state(2)).handled).toBe(false);
  });
  it('greeting carrying a question reaches the brain', () => {
    expect(processRapportRepair('hi, vest price?', state(0)).handled).toBe(false);
    expect(processRapportRepair('hello what is the shipping cost', state(0)).handled).toBe(false);
  });
});
