import { describe, it, expect } from 'vitest';
import { dedupeSnapshotChunks } from '../utils/knowledge-chunks';

describe('batch J — snapshot fallback keeps newest version per source', () => {
  it('old and new versions of one page do not both answer', () => {
    const newest = [
      { content: 'Cooling Vest A$59.95', metadata: { sourceUrl: 'https://shop.example/vest' } },
      { content: 'Shipping policy v2', metadata: { sourceUrl: 'https://shop.example/shipping' } },
    ];
    const older = [
      { content: 'Cooling Vest A$49.95', metadata: { sourceUrl: 'https://shop.example/vest' } },
      { content: 'Returns policy', metadata: { sourceUrl: 'https://shop.example/returns' } },
    ];
    const out = dedupeSnapshotChunks([newest, older]);
    expect(out.map((c) => c.content)).toEqual([
      'Cooling Vest A$59.95', 'Shipping policy v2', 'Returns policy',
    ]);
  });

  it('unkeyed chunks dedupe on exact content only', () => {
    const out = dedupeSnapshotChunks([
      [{ content: 'Same fact' }],
      [{ content: 'Same fact' }, { content: 'Other fact' }],
    ]);
    expect(out.map((c) => c.content)).toEqual(['Same fact', 'Other fact']);
  });
});
