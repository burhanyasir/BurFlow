import { describe, it, expect } from 'vitest';
import { composeResponse } from '../orchestrator/response-composer';
import { createInitialState } from '../orchestrator/state-manager';

const policy: any = {};

describe('response composer — handle/domain sentence splitting', () => {
  it('keeps @wagbreeze.au intact', () => {
    const state = createInitialState('s1', 't1', policy);
    const r = composeResponse(
      'Contact us through our Contact us page or on Instagram at @wagbreeze.au with photo proof. We will offer a refund.',
      state, '',
    );
    expect(r.text).toContain('@wagbreeze.au');
    expect(r.text).not.toContain('@wagbreeze. au');
  });
  it('keeps domains and decimals intact while deduping sentences', () => {
    const state = createInitialState('s2', 't1', policy);
    const r = composeResponse(
      'The vest is A$59.95 on wagbreeze-au.myshopify.com today. The vest is A$59.95 on wagbreeze-au.myshopify.com today.',
      state, '',
    );
    expect(r.text).toContain('A$59.95');
    expect(r.text).toContain('wagbreeze-au.myshopify.com');
    expect(r.text.match(/59\.95/g)).toHaveLength(1);
  });
});
