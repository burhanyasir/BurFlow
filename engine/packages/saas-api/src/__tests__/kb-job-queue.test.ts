import { describe, expect, it } from 'vitest';
import { KbJobQueue } from '../workers/kb-job-queue';

describe('KbJobQueue.claimNext', () => {
  it('binds one parameter per SQL placeholder', () => {
    let sql = '';
    let args: unknown[] = [];
    const db = {
      prepare(statement: string) {
        sql = statement;
        return {
          get(...params: unknown[]) {
            args = params;
            return undefined;
          },
        };
      },
    };

    const queue = new KbJobQueue(db as never);

    expect(queue.claimNext()).toBeNull();
    expect(args).toHaveLength((sql.match(/\?/g) ?? []).length);
    expect(args).toHaveLength(3);
    expect(new Set(args).size).toBe(1);
  });
});
