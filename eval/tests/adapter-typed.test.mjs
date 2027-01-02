// Product-adapter smoke test: proves eval/adapter-typed.mjs
// answers from product code (typed planner/executor/renderer),
// not the fixture responder. Skips when engine dist is not
// built (harness must stay dependency-free); the gate itself is
// `node runner.mjs --local ./adapter-typed.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const distBuilt = existsSync(join(here,
  '../../engine/packages/saas-api/dist/services/typed-shadow.js'));

test('typed adapter: basket total from product executor',
  { skip: !distBuilt && 'engine dist not built' }, async () => {
    const { default: respond } = await import('../adapter-typed.mjs');
    const out = await respond({
      id: 'smoke-basket', category: 'basket', critical: true,
      tenant: { slug: 'burhan-s-organization-9ee3ad', kind: 'commerce-pet' },
      input: { kind: 'typed',
        text: '2 cooling vest aur 2 cooling mat ka total kitna hoga?' },
      assertions: {},
    });
    assert.match(out.responseText, /A\$229\.85/);
    assert.doesNotMatch(out.responseText, /A\$249\.85/);
  });

test('typed adapter: unknown tenant errors, never invents',
  { skip: !distBuilt && 'engine dist not built' }, async () => {
    const { default: respond } = await import('../adapter-typed.mjs');
    await assert.rejects(() => respond({
      id: 'smoke-unknown', category: 'basket', critical: false,
      tenant: { slug: 'no-such-tenant', kind: 'x' },
      input: { kind: 'typed', text: 'price?' }, assertions: {},
    }), /no product records/);
  });
