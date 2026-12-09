import { describe, it, expect } from 'vitest';
import { assertPublicUrl, isPrivateIpAddress, SsrfBlockedError } from '../services/ssrf-guard';
import { createDatabase } from '../db/database';
import { UserRepository } from '../db/repositories';
import { hashToken } from '../auth';

describe('SSRF guard', () => {
  it('classifies private/reserved IPs', () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.1.1', '192.168.1.1', '169.254.169.254',
      '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '224.0.0.1']) {
      expect(isPrivateIpAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
      expect(isPrivateIpAddress(ip), ip).toBe(false);
    }
  });

  it('blocks private literal hosts and non-http schemes', async () => {
    await expect(assertPublicUrl('http://127.0.0.1/admin')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicUrl('http://169.254.169.254/latest/meta-data')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicUrl('http://localhost:3457/')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicUrl('ftp://example.com/file')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicUrl('https://user:pass@example.com/')).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('blocks public names resolving to private addresses (DNS rebinding shape)', async () => {
    const lookupImpl = async () => [{ address: '169.254.169.254', family: 4 }];
    await expect(assertPublicUrl('https://evil.example.com/', { lookupImpl }))
      .rejects.toThrow(/private network/);
  });

  it('allows public names resolving to public addresses', async () => {
    const lookupImpl = async () => [{ address: '93.184.216.34', family: 4 }];
    const url = await assertPublicUrl('https://example.com/page', { lookupImpl });
    expect(url.hostname).toBe('example.com');
  });

  it('fails closed when DNS resolution fails', async () => {
    const lookupImpl = async () => { throw new Error('ENOTFOUND'); };
    await expect(assertPublicUrl('https://nope.example.com/', { lookupImpl }))
      .rejects.toBeInstanceOf(SsrfBlockedError);
  });
});

describe('reset/verification tokens hashed at rest', () => {
  it('stores only hashes and still resolves raw tokens', () => {
    const db = createDatabase(':memory:');
    const repo = new UserRepository(db);
    const user = repo.create({
      email: 'a@example.com', password: 'password123', name: 'A',
      verificationToken: 'raw-verify-token', verificationTokenExpiry: new Date(Date.now() + 3600_000).toISOString(),
    });
    const row = db.prepare('SELECT verification_token FROM users WHERE id = ?').get(user.id) as any;
    expect(row.verification_token).toBe(hashToken('raw-verify-token'));
    expect(row.verification_token).not.toContain('raw-verify-token');
    expect(repo.findByVerificationToken('raw-verify-token')?.id).toBe(user.id);

    repo.update(user.id, { resetToken: 'raw-reset-token', resetTokenExpiry: new Date(Date.now() + 3600_000).toISOString() });
    const row2 = db.prepare('SELECT reset_token FROM users WHERE id = ?').get(user.id) as any;
    expect(row2.reset_token).toBe(hashToken('raw-reset-token'));
    expect(repo.findByResetToken('raw-reset-token')?.id).toBe(user.id);
    expect(repo.findByResetToken('wrong-token')).toBeNull();
    db.close();
  });
});
