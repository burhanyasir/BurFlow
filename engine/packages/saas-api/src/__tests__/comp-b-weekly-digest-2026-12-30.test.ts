import { describe, it, expect } from 'vitest';
import {
  buildKnowledgeGapDigest, renderKnowledgeGapDigestText,
} from '../services/weekly-digest';

describe('comp-b knowledge-gap weekly digest', () => {
  it('ranks by unresolved asks and drops fully-resolved clusters', () => {
    const digest = buildKnowledgeGapDigest([
      { topic: 'shipping', questionPattern: 'Do you ship to Perth?', occurrenceCount: 9, resolutionCount: 9 },
      { topic: 'sizing', questionPattern: 'Size for a 40kg dog?', occurrenceCount: 6, resolutionCount: 1 },
      { topic: 'returns', questionPattern: 'Return window?', occurrenceCount: 3, resolutionCount: 0 },
    ]);
    expect(digest.unresolvedAsks).toBe(8);
    expect(digest.topGaps.map((g) => g.topic)).toEqual(['sizing', 'returns']);
    expect(digest.topGaps[0].unresolved).toBe(5);
    expect(digest.topGaps[0].asked).toBe(6);
  });

  it('caps at five topics and never invents counts', () => {
    const clusters = Array.from({ length: 8 }, (_, i) => ({
      topic: `t${i}`, questionPattern: `q${i}?`, occurrenceCount: 8 - i, resolutionCount: 0,
    }));
    const digest = buildKnowledgeGapDigest(clusters, { truncated: true });
    expect(digest.topGaps).toHaveLength(5);
    expect(digest.unresolvedAsks).toBe(36);
    const text = renderKnowledgeGapDigestText(digest, 7);
    expect(text).toContain('36 unanswered asks');
    expect(text).toContain('top topics shown');
    expect(text).toContain('Knowledge → Unanswered questions');
  });

  it('empty week says so plainly', () => {
    const text = renderKnowledgeGapDigestText(buildKnowledgeGapDigest([]), 7);
    expect(text).toContain('None. Every question in this period was answered');
  });

  it('clamps bad counts instead of printing nonsense', () => {
    const digest = buildKnowledgeGapDigest([
      { topic: 'x', questionPattern: 'q?', occurrenceCount: 2, resolutionCount: 99 },
      { topic: 'y', questionPattern: 'q2?', occurrenceCount: -3, resolutionCount: 0 },
    ]);
    expect(digest.topGaps).toHaveLength(0);
    expect(digest.unresolvedAsks).toBe(0);
  });
});
