/**
 * Security149: credential-bearing page URLs leak to third-party analytics.
 *
 * PostHog is initialised with capture_pageview: true and no before_send
 * hook, so every captured event carries PostHog's automatic URL
 * properties verbatim: $current_url (full location.href, query AND
 * fragment — posthog-js only strips fragments when
 * disable_capture_url_hashes is set, which it was not), $referrer,
 * $initial_current_url, $session_entry_url. This app puts live
 * credentials in exactly those places:
 *   /reset-password?token=<1h reset token>
 *   /verify-email?token=<24h verification token>
 *   /invite/<team invitation token>          (path segment)
 *   /auth/google/callback#token=<access JWT>&refreshToken=<refresh>
 * sanitizeAnalyticsProps only strips visitor-typed keys from explicit
 * track() props; it never sees the automatic URL properties. Any
 * captured event fired while such a URL is current (or is the referrer
 * / session-entry URL) ships the credential to PostHog, where it sits
 * in event storage readable by anyone with project access — a reset /
 * invite / refresh token usable until expiry or first use.
 *
 * Fix: a before_send hook (sanitizeAnalyticsEvent) that rewrites every
 * URL-shaped string property to origin + pathname only (userinfo,
 * query and fragment dropped; the /invite/<token> path segment
 * redacted), plus disable_capture_url_hashes: true as defence-in-depth.
 * Page paths and utm_* campaign properties are preserved.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
// @ts-ignore - frontend module, plain TS (import.meta only inside functions)
import { sanitizeAnalyticsEvent, sanitizeAnalyticsUrl } from '../../../../../frontend/src/lib/analytics';

const RESET = 'https://bur-flow.vercel.app/reset-password?token=RESETSECRET123';
const VERIFY = 'https://bur-flow.vercel.app/verify-email?token=VERIFYSECRET123';
const INVITE = 'https://bur-flow.vercel.app/invite/INVITESECRET123';
const GOOGLE = 'https://bur-flow.vercel.app/auth/google/callback#token=ACCESSJWT&refreshToken=REFRESHSECRET&next=%2Fdashboard';

describe('security149 analytics URL credential leak', () => {
  it('sanitizeAnalyticsUrl strips query credentials (reset/verify tokens)', () => {
    expect(sanitizeAnalyticsUrl(RESET)).toBe('https://bur-flow.vercel.app/reset-password');
    expect(sanitizeAnalyticsUrl(VERIFY)).toBe('https://bur-flow.vercel.app/verify-email');
  });

  it('sanitizeAnalyticsUrl strips fragment credentials (Google callback tokens)', () => {
    const out = sanitizeAnalyticsUrl(GOOGLE);
    expect(out).toBe('https://bur-flow.vercel.app/auth/google/callback');
    expect(out).not.toContain('REFRESHSECRET');
  });

  it('sanitizeAnalyticsUrl redacts the invite token path segment', () => {
    const out = sanitizeAnalyticsUrl(INVITE);
    expect(out).not.toContain('INVITESECRET123');
    expect(out).toContain('/invite/');
  });

  it('sanitizeAnalyticsUrl drops userinfo and leaves ordinary URLs/paths intact', () => {
    expect(sanitizeAnalyticsUrl('https://user:pass@shop.example/pricing?utm_source=x'))
      .toBe('https://shop.example/pricing');
    expect(sanitizeAnalyticsUrl('https://bur-flow.vercel.app/pricing'))
      .toBe('https://bur-flow.vercel.app/pricing');
    expect(sanitizeAnalyticsUrl('Start free')).toBe('Start free');
    expect(sanitizeAnalyticsUrl(42)).toBe(42);
    expect(sanitizeAnalyticsUrl(undefined)).toBe(undefined);
  });

  it('before_send hook cleans automatic URL properties on a captured event', () => {
    const event = {
      uuid: 'x',
      event: '$pageview',
      properties: {
        $current_url: RESET,
        $initial_current_url: INVITE,
        $session_entry_url: GOOGLE,
        $referrer: VERIFY,
        $pathname: '/reset-password',
        utm_source: 'newsletter',
        label: 'Start free',
      },
    };
    const out = sanitizeAnalyticsEvent(event as any);
    const blob = JSON.stringify(out);
    for (const secret of ['RESETSECRET123', 'VERIFYSECRET123', 'INVITESECRET123', 'ACCESSJWT', 'REFRESHSECRET']) {
      expect(blob).not.toContain(secret);
    }
    expect(out.properties.$current_url).toBe('https://bur-flow.vercel.app/reset-password');
    expect(out.properties.utm_source).toBe('newsletter');
    expect(out.properties.label).toBe('Start free');
    expect(sanitizeAnalyticsEvent(null)).toBeNull();
  });

  it('posthog.init wires the hook and disables hash capture', () => {
    const src = readFileSync(join(__dirname, '../../../../../frontend/src/lib/analytics.ts'), 'utf8');
    expect(src).toContain('before_send: sanitizeAnalyticsEvent');
    expect(src).toContain('disable_capture_url_hashes: true');
  });
});
