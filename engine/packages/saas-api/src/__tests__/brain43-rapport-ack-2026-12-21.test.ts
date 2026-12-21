import { describe, it, expect } from 'vitest';
import { processRapportRepair, createInitialState } from '../orchestrator';

// Brain43 (2026-12-21 13:55 PKT live, 3f51f11): fresh-session
// "right" on the WagBreeze tenant got "Hi! Great to meet you" from
// this rapport layer — the ack list only covered ok/alright/cool/
// great/nice (brain20), so right/yeah and the Roman Urdu acks fell
// into the filler greeting. Ack class = brief ack + offer help on
// every turn; greetings still greet; yes/no/sure/yeah mid-thread
// pass to the brain so booking/order slot capture is untouched.
const policy = { qualification: {}, cta: {}, smallTalk: {}, trustBuilding: {} } as any;
let n = 0;
const state = (turnCount = 0) => {
  const c = createInitialState(`brain43-${++n}`, 'tenant', policy);
  c.turnCount = turnCount;
  return c;
};

describe('brain43 rapport: ack class is not a fresh greeting', () => {
  it.each(['right', 'yeah', 'ok', 'acha', 'theek hai', 'samajh gaya', 'theek hai, samajh gaya'])(
    'fresh "%s": brief ack, never Great to meet you', (m) => {
      const r = processRapportRepair(m, state(0));
      expect(r.handled).toBe(true);
      expect(r.response).not.toMatch(/Great to meet you/i);
      expect(r.response).toMatch(/got it|ji bilkul|what else|kuch janna|help/i);
    });
  it.each(['right', 'acha', 'theek hai'])(
    'mid-conversation "%s" continues the thread', (m) => {
      const r = processRapportRepair(m, state(2));
      expect(r.handled).toBe(true);
      expect(r.response).not.toMatch(/Great to meet you/i);
      expect(r.response).toMatch(/got it|ji bilkul|what else|kuch janna/i);
    });
  it.each(['hi', 'hello', 'hey'])('greeting "%s" still greets', (m) => {
    const r = processRapportRepair(m, state(0));
    expect(r.handled).toBe(true);
    expect(r.response).toMatch(/Hi|help you/i);
  });
  it.each(['yes', 'no', 'sure', 'yeah'])(
    'affirmation "%s" mid-conversation passes to the brain (booking confirm)', (m) => {
      expect(processRapportRepair(m, state(2)).handled).toBe(false);
    });
  it.each(['yes', 'sure'])('fresh "%s" is an ack, not a greeting', (m) => {
    const r = processRapportRepair(m, state(0));
    expect(r.handled).toBe(true);
    expect(r.response).not.toMatch(/Great to meet you/i);
  });
});
