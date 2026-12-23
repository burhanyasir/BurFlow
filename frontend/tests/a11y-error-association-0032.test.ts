// Team4 2026-12-23 00:32 PKT — error-identification association class.
// Char-counter announcer class itself already shipped (2026-12-22 00:32:
// counter visual-only, threshold announce once, over-limit aria-invalid +
// announced reason). Remaining hole in the same class: the reason is not
// programmatically associated with the field. Widget input past 2000
// chars gets aria-invalid but no aria-describedby, so an SR user who
// tabs away and back hears only "invalid" with no stated reason (the
// one-shot announcement is gone, the visual counter is aria-hidden).
// Same shape on the auth pages: Login/Signup errors are role="alert"
// with aria-invalid but no id/describedby link back to the field;
// Forgot/Reset errors have neither aria-invalid nor role nor link —
// purely visual red text (WCAG 3.3.1 error identification / 1.3.1).
// Fix pattern matches ui/Input.tsx already in the codebase:
// error <p id="{field}-error" role="alert"> + conditional
// aria-describedby="{field}-error" + aria-invalid.
// Wiring evidence only — no real SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const readRoot = (rel: string) => readFileSync(join(here, '..', '..', rel), 'utf8');

// [file, fieldId, errorKey] — every auth field that renders a field error.
const AUTH_FIELDS: Array<[string, string, string]> = [
  ['src/pages/auth/LoginPage.tsx', 'login-email', 'email'],
  ['src/pages/auth/LoginPage.tsx', 'login-password', 'password'],
  ['src/pages/auth/SignupPage.tsx', 'signup-name', 'name'],
  ['src/pages/auth/SignupPage.tsx', 'signup-email', 'email'],
  ['src/pages/auth/SignupPage.tsx', 'signup-password', 'password'],
  ['src/pages/auth/SignupPage.tsx', 'signup-confirm', 'confirmPassword'],
  ['src/pages/auth/ForgotPasswordPage.tsx', 'forgot-email', 'email'],
  ['src/pages/auth/ResetPasswordPage.tsx', 'reset-password', 'password'],
  ['src/pages/auth/ResetPasswordPage.tsx', 'reset-confirm', 'confirmPassword'],
];

for (const [file, fieldId, key] of AUTH_FIELDS) {
  test(`${fieldId}: error text is associated with the field`, () => {
    const src = read(file);
    // Error node carries the id the field points at, and stays an alert
    // so it is announced when it appears on submit.
    assert.match(
      src,
      new RegExp(`id="${fieldId}-error"[^>]*role="alert"|role="alert"[^>]*id="${fieldId}-error"`),
      `${file}: error <p> for ${fieldId} needs id="${fieldId}-error" + role="alert"`,
    );
    // Field points at that error only while the error exists (no
    // dangling describedby when valid).
    assert.ok(
      src.includes(`aria-describedby={errors.${key} ? '${fieldId}-error' : undefined}`),
      `${file}: ${fieldId} needs conditional aria-describedby to ${fieldId}-error`,
    );
    // Invalid state is programmatic, not colour alone.
    assert.ok(
      src.includes(`aria-invalid={!!errors.${key}}`),
      `${file}: ${fieldId} needs aria-invalid={!!errors.${key}}`,
    );
  });
}

test('widget input: over-limit reason is describedby-associated, not announce-once only', () => {
  const src = readRoot('engine/packages/widget/src/chat-ui.ts');
  // A dedicated (visually hidden, not display:none) error node exists.
  assert.match(src, /cw-input-limit-error/, 'chat-ui.ts: limit error node missing');
  // updateCharCounter wires describedby + error text together with
  // aria-invalid past 2000, and clears all three back under the limit.
  assert.match(
    src,
    /setAttribute\('aria-describedby', this\.inputLimitErrorEl\.id\)/,
    'chat-ui.ts: over-limit must set aria-describedby to the limit error node',
  );
  assert.match(
    src,
    /removeAttribute\('aria-describedby'\)/,
    'chat-ui.ts: back under limit must remove aria-describedby',
  );
  // The associated text is the same localized reason that is announced.
  assert.match(
    src,
    /inputLimitErrorEl\.textContent = t\('input\.too_long', this\.config\.locale\)/,
    'chat-ui.ts: limit error node must carry localized input.too_long text',
  );
});
