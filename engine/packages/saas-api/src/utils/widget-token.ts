import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { isExplicitDevOrTestEnv } from './env-config';

/**
 * Widget tokens (security19): the payload carries the INTERNAL tenant
 * id, so it must never be readable by the visitor holding the token.
 * New tokens are AES-256-GCM encrypted (`v2.<iv>.<ciphertext>.<tag>`,
 * base64url parts, key derived from WIDGET_SECRET) — opaque to anyone
 * without the secret. Legacy `base64url(json).hmac-hex` tokens are
 * still accepted so already-embedded widgets keep working; they carry
 * a 30-minute TTL, so the plaintext format dies out on its own and no
 * new one is ever minted.
 */
export interface WidgetTokenPayload {
  tenantId: string;
  type: 'widget';
  aud?: string;
  iat: number;
  exp: number;
}

const DEV_ONLY_WIDGET_SECRETS = new Set([
  'development-widget-secret-do-not-use-in-production',
  'dev-widget-secret',
  'local-dev-widget-secret-1234567890123456789012345678901234567890',
]);

/**
 * Resolves the configured widget-token secret. Returns null when the
 * secret is missing or (outside explicit development/test) set to a
 * known development value, so minting/verification fail closed instead
 * of falling back to a hardcoded secret.
 */
export function getWidgetSecret(): string | null {
  const secret = process.env.WIDGET_SECRET;
  if (!secret) return null;
  if (!isExplicitDevOrTestEnv() && DEV_ONLY_WIDGET_SECRETS.has(secret)) {
    return null;
  }
  return secret;
}

function tokenKey(secret: string): Buffer {
  return createHash('sha256').update(`burflow-widget-token-v2:${secret}`).digest();
}

export function mintWidgetToken(payload: WidgetTokenPayload, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', tokenKey(secret), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return ['v2', iv.toString('base64url'), ciphertext.toString('base64url'), tag.toString('base64url')].join('.');
}

function parsePayload(raw: string): WidgetTokenPayload | null {
  try {
    const payload = JSON.parse(raw) as WidgetTokenPayload;
    if (!payload || payload.type !== 'widget' || typeof payload.tenantId !== 'string' || !payload.tenantId) return null;
    if (typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function decryptV2(parts: string[], secret: string): WidgetTokenPayload | null {
  if (parts.length !== 4) return null;
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) return null;
    const decipher = createDecipheriv('aes-256-gcm', tokenKey(secret), iv);
    decipher.setAuthTag(tag);
    const raw = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return parsePayload(raw);
  } catch {
    return null;
  }
}

function verifyLegacy(token: string, secret: string): WidgetTokenPayload | null {
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  const expected = createHmac('sha256', secret).update(encoded).digest('hex');
  const sigBuf = Buffer.from(sig, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) return null;
  return parsePayload(Buffer.from(encoded, 'base64url').toString('utf8'));
}

/**
 * Verifies a widget token and its origin binding. Returns the internal
 * tenant id for server-side use only — callers must not echo it back
 * on public surfaces (security19).
 */
export function verifyWidgetTokenPayload(
  token: string,
  secret: string,
  requestOrigin?: string,
): { tenantId: string } | null {
  if (!token || typeof token !== 'string') return null;
  const payload = token.startsWith('v2.')
    ? decryptV2(token.split('.'), secret)
    : verifyLegacy(token, secret);
  if (!payload) return null;
  // Origin binding: if token has aud, verify it matches request origin
  if (payload.aud && !requestOrigin) return null;
  if (payload.aud && requestOrigin) {
    try {
      if (new URL(payload.aud).origin !== new URL(requestOrigin).origin) return null;
    } catch {
      return null;
    }
  }
  return { tenantId: payload.tenantId };
}
