import { describe, it, expect } from 'vitest';
import { assertTenantId, ConversationRepository, WidgetConfigRepository } from '../db/repositories';

// Platform-dec30 (7): tenant-scoped data layer throws without tenantId
// instead of inserting orphan rows / silently matching nothing.
const fakeDb = { prepare: () => { throw new Error('db should not be reached'); } } as any;

describe('platform-dec30 tenant guard', () => {
  it('assertTenantId throws on empty/missing, passes real id', () => {
    expect(() => assertTenantId('')).toThrow(/tenantId is required/);
    expect(() => assertTenantId('   ')).toThrow(/tenantId is required/);
    expect(() => assertTenantId(undefined)).toThrow(/tenantId is required/);
    expect(() => assertTenantId('tenant-1')).not.toThrow();
  });
  it('repository writes/reads throw before touching DB', () => {
    expect(() => new ConversationRepository(fakeDb).create('', 'sess')).toThrow(/tenantId is required/);
    expect(() => new ConversationRepository(fakeDb).findBySession('', 'sess')).toThrow(/tenantId is required/);
    expect(() => new WidgetConfigRepository(fakeDb).get('')).toThrow(/tenantId is required/);
  });
});
