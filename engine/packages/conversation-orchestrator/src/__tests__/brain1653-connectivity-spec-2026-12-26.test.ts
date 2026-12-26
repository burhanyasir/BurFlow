import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1653 (2026-12-26): versioned connectivity spec attribute
 * (Bluetooth / Wi-Fi) listed in the KB canned-declined EN + RU —
 * vertical1553 skipped defect #1. The typed spec facet's
 * attribute vocabulary (ram/storage/switch/...) had no
 * connectivity noun, so a listed "Bluetooth 5.3" / "Wi-Fi 6"
 * never entered the spec facet and the generic canned decline
 * (or an order-push with no answer) shipped. Class-generic:
 * electronics + fitness, bare / "version" / "supports" KB
 * shapes, presence ask, sibling-product guard, compound with
 * price; unpublished connectivity still declines facet-named
 * honest with zero invented version.
 */
const CANNED = /don't have that in the details listed here|ye tafseel mere paas/i;
const HONEST = /not listed|listed nahi|don't have|won't guess|will not guess/i;

async function ask(profile: any, kb: string, message: string) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory,
    tenantId: 'brain1653-tenant', knowledgeBaseProvider: provider,
    businessProfile: profile,
  } as any);
  return out.responseText as string;
}

const ELEC = { companyName: 'VoltEdge', businessType: 'electronics store', domain: 'voltedge.myshopify.com' };
const KB_HEADPHONES = '[Products] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3, 40-hour battery. Free shipping, dispatch within 2 business days.';
const KB_SPEAKER = '[Products] Product: Portable Speaker\nPrice: USD 49.95\nBluetooth version 5.1, 12-hour battery. Free shipping.';
const KB_WATCH = '[Products] Product: Smart Watch\nPrice: USD 129\nSupports Bluetooth 5.0 and heart-rate tracking. Free shipping.';
const KB_ROUTER = '[Products] Product: Home Router\nPrice: USD 79\nWi-Fi 6, dual band. Free shipping.';
const KB_WIRED = '[Products] Product: Wired Headphones\nPrice: USD 29.95\n3.5mm cable, 40-hour battery.';
const KB_TWO = '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 89.95\nBluetooth 5.3, 40-hour battery.\n\n[Portable Speaker] Product: Portable Speaker\nPrice: USD 49.95\nBluetooth version 5.1, 12-hour battery.';

function expectAnswered(text: string, q: string, want: RegExp) {
  expect(text, q).toMatch(want);
  expect(text, q).not.toMatch(CANNED);
  expect(text.toLowerCase(), q).not.toContain('temporarily unavailable');
}

describe('brain1653: listed connectivity version answered, not canned', () => {
  it('electronics EN + RU bare Bluetooth shape', async () => {
    expectAnswered(await ask(ELEC, KB_HEADPHONES, 'Which Bluetooth version do they have?'), 'bt en', /5\.3/);
    expectAnswered(await ask(ELEC, KB_HEADPHONES, 'bluetooth version kya hai?'), 'bt ru', /5\.3/);
  }, 60000);

  it('named thing + "version" KB shape (speaker), no order-push-only', async () => {
    expectAnswered(await ask(ELEC, KB_SPEAKER, 'What Bluetooth version is the speaker?'), 'speaker', /5\.1/);
  }, 60000);

  it('fitness vertical + "supports" KB shape (smart watch)', async () => {
    const fit = { companyName: 'PulseFit', businessType: 'fitness store' };
    expectAnswered(await ask(fit, KB_WATCH, 'Which Bluetooth version does the smart watch support?'), 'watch', /5\.0/);
  }, 60000);

  it('Wi-Fi version answered (router)', async () => {
    expectAnswered(await ask(ELEC, KB_ROUTER, 'Which Wi-Fi version does it support?'), 'wifi', /wi-?fi 6/i);
  }, 60000);

  it('presence ask answered from listed spec', async () => {
    expectAnswered(await ask(ELEC, KB_HEADPHONES, 'Do they have Bluetooth?'), 'presence', /bluetooth 5\.3/i);
  }, 60000);

  it('sibling guard: speaker ask quotes speaker version, never headphones', async () => {
    const r = await ask(ELEC, KB_TWO, 'What Bluetooth version is the speaker?');
    expectAnswered(r, 'sibling', /5\.1/);
    expect(r).not.toMatch(/5\.3/);
  }, 60000);

  it('compound: Bluetooth version + price both answered', async () => {
    const r = await ask(ELEC, KB_HEADPHONES, 'Which Bluetooth version do they have and how much are they?');
    expectAnswered(r, 'compound', /5\.3/);
    expect(r).toMatch(/89\.95/);
  }, 60000);

  it('unpublished connectivity declines facet-named honest, zero invented', async () => {
    const bt = await ask(ELEC, KB_WIRED, 'Which Bluetooth version do they have?');
    expect(bt).toMatch(HONEST);
    expect(bt).toMatch(/bluetooth/i);
    expect(bt).not.toMatch(CANNED);
    expect(bt).not.toMatch(/\b[45]\.\d\b/);
    const wifi = await ask(ELEC, KB_HEADPHONES, 'Which Wi-Fi version do they support?');
    expect(wifi).toMatch(HONEST);
    expect(wifi).toMatch(/wi-?fi/i);
    expect(wifi).not.toMatch(CANNED);
    expect(wifi).not.toMatch(/wi-?fi [456]/i);
  }, 60000);
});
