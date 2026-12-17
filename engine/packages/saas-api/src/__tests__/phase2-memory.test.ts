import { describe, expect, it } from 'vitest';
import { ConversationStateManager, MAX_RECENT_TURNS, MAX_RECENT_TURN_CHARS } from '../orchestrator/state-manager';
import { executePipeline } from '../orchestrator/pipeline';

describe('Phase2 multi-turn memory (bounded, tenant+visitor scoped)', () => {
  it('keeps only the last N turns, each field capped', () => {
    const mgr = new ConversationStateManager();
    const state = mgr.getOrCreate('sess-1', 'tenant-a');
    for (let i = 1; i <= MAX_RECENT_TURNS + 5; i++) {
      mgr.recordTurn(state, `question ${i} ${'x'.repeat(2000)}`, `answer ${i}`, []);
    }
    expect(state.recentTurns).toHaveLength(MAX_RECENT_TURNS);
    expect(state.recentTurns[0].message).toContain(`question 6`);
    expect(state.recentTurns[MAX_RECENT_TURNS - 1].message).toContain(`question ${MAX_RECENT_TURNS + 5}`);
    for (const t of state.recentTurns) {
      expect(t.message.length).toBeLessThanOrEqual(MAX_RECENT_TURN_CHARS);
      expect(t.response.length).toBeLessThanOrEqual(MAX_RECENT_TURN_CHARS);
    }
  });

  it('same sessionId under another tenant never sees the turns', () => {
    const mgr = new ConversationStateManager();
    const a = mgr.getOrCreate('shared-session', 'tenant-a');
    mgr.recordTurn(a, 'How much is the cooling vest?', 'A$59.95', []);
    const b = mgr.getOrCreate('shared-session', 'tenant-b');
    expect(b.recentTurns).toEqual([]);
    expect(b.turnCount).toBe(0);
    const aAgain = mgr.getOrCreate('shared-session', 'tenant-a');
    expect(aAgain.recentTurns).toHaveLength(1);
    // A different visitor on the same tenant is isolated too.
    const otherVisitor = mgr.getOrCreate('other-session', 'tenant-a');
    expect(otherVisitor.recentTurns).toEqual([]);
  });

  it('pipeline hands the brain more than one prior turn', async () => {
    const seenTurnCounts: number[] = [];
    const seenMessages: string[][] = [];
    const brainFunction = async (input: any) => {
      const turns = input.legacyMemory?.turns || [];
      seenTurnCounts.push(turns.length);
      seenMessages.push(turns.map((t: any) => t.message));
      return {
        responseText: `Answer to: ${input.message}`,
        legacyMemory: { turns, topics: [], funnelStage: 'discovery' },
        quickReplies: [],
        suggestedOptions: [],
      };
    };
    const sessionId = `phase2-${Date.now()}`;
    const questions = [
      'How much is the dog cooling vest?',
      'What about the 2-pack price for two dogs?',
      'And can I wash it after a beach day?',
      'Which size fits a medium dog?',
    ];
    for (const message of questions) {
      await executePipeline({ message, sessionId, tenantId: 'tenant-memory', brainFunction });
    }
    // Turn 4 must see turns 1-3 (previously only the single last turn).
    expect(seenTurnCounts[3]).toBe(3);
    expect(seenMessages[3][0]).toContain('cooling vest');
    expect(seenMessages[3][2]).toContain('wash it');

    // Same sessionId, different tenant: brain sees zero prior turns.
    await executePipeline({
      message: 'How much is the dog cooling vest?',
      sessionId,
      tenantId: 'tenant-other',
      brainFunction,
    });
    expect(seenTurnCounts[seenTurnCounts.length - 1]).toBe(0);
  });
});
