// Team4 2026-12-23 08:32 PKT — Toast live-region / timing class.
// ToastProvider is mounted app-wide (App.tsx) with ~238 addToast call
// sites, but every toast was role="alert" (assertive — success/info
// interrupted the screen reader like errors) nested inside an
// aria-live="polite" container (conflicting/double announcement), the
// Dismiss button sat INSIDE the alert with an indistinguishable label,
// and every toast auto-dismissed after a flat 5s: long errors vanished
// unread, hover/focus did not pause the timer, and a focused Dismiss
// unmounting dropped focus to <body>. Motion also ignored
// prefers-reduced-motion. Fix: per-variant live role on the message
// only (error/warning = alert, success/info = status), error/warning
// persist until dismissed, success/info duration scales with message
// length and pauses on hover/focus, dismiss label names its message,
// focus is re-homed when the focused toast goes away, reduced motion
// respected. Pure decisions live in toastCore (same split as
// menuKeyboardCore); wiring asserts Toast.tsx mounts them.
// jsdom/source evidence only — no real SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const toast = read('src/components/ui/Toast.tsx');
const corePath = join(here, '..', 'src/hooks/toastCore.ts');
const core: any = existsSync(corePath) ? await import(corePath) : {};

test('live role by variant: only error/warning interrupt (alert)', () => {
  assert.equal(typeof core.toastLiveRole, 'function', 'core must decide live role (pre-fix: none)');
  assert.equal(core.toastLiveRole('error'), 'alert');
  assert.equal(core.toastLiveRole('warning'), 'alert');
  assert.equal(core.toastLiveRole('success'), 'status', 'success must not interrupt like an error');
  assert.equal(core.toastLiveRole('info'), 'status');
});

test('timing: error/warning persist, success/info scale with length', () => {
  assert.equal(typeof core.toastDurationMs, 'function', 'core must decide duration (pre-fix: flat 5000)');
  assert.equal(core.toastDurationMs('Network error while saving the answer', 'error'), null,
    'error stays until dismissed — it is often the only failure feedback');
  assert.equal(core.toastDurationMs('Careful', 'warning'), null);
  const short = core.toastDurationMs('Saved', 'success');
  assert.ok(short >= 5000, `short success keeps at least the old 5s, got ${short}`);
  const long = core.toastDurationMs(
    'Generated a fairly long summary of everything that just happened on this page for you', 'info');
  assert.ok(long > short, `long message gets more reading time (${long} > ${short})`);
  assert.ok(long <= 20000, 'auto-dismiss still bounded');
});

test('dismiss label names its own message; focus re-home index', () => {
  assert.equal(typeof core.toastDismissLabel, 'function');
  assert.match(core.toastDismissLabel('Saved to knowledge base'), /Saved to knowledge base/);
  assert.equal(typeof core.toastRehomeIndex, 'function');
  assert.equal(core.toastRehomeIndex(1, 2), 1, 'next toast slides into the slot');
  assert.equal(core.toastRehomeIndex(2, 2), 1, 'clamped to new last');
  assert.equal(core.toastRehomeIndex(0, 0), null, 'none left: caller re-homes to region');
  assert.equal(core.toastRehomeIndex(-1, 3), null, 'nothing focused: never invent a target');
});

test('wiring: no polite container wrapping alerts, button outside live node', () => {
  assert.doesNotMatch(toast, /aria-live="polite"/,
    'container must not be a polite live region around assertive alerts');
  assert.doesNotMatch(toast, /role="alert"/,
    'role must come from toastLiveRole per variant, not hard-coded alert');
  assert.match(toast, /toastLiveRole\(t\.variant\)/);
  assert.match(toast, /aria-atomic="true"/);
  assert.match(toast, /role="region"[^>]*aria-label="Notifications"|aria-label="Notifications"[^>]*role="region"/,
    'labelled region (aria-label on a generic div was ignored)');
  assert.match(toast, /aria-label=\{toastDismissLabel\(t\.message\)\}/,
    'dismiss buttons distinguishable when several toasts stack');
  assert.match(toast, /aria-hidden="true"[^>]*focusable="false"|focusable="false"[^>]*aria-hidden="true"/,
    'decorative icons hidden from AT');
});

test('wiring: timer pauses on hover/focus, focus rescued, reduced motion', () => {
  assert.doesNotMatch(toast, /setTimeout\(\(\) => removeToast\(id\), 5000\)/,
    'flat 5s auto-dismiss for everything must go');
  assert.match(toast, /toastDurationMs\(/);
  assert.match(toast, /onMouseEnter=/, 'hover pauses auto-dismiss');
  assert.match(toast, /onFocus=/, 'focus inside pauses auto-dismiss');
  assert.match(toast, /toastRehomeIndex\(/, 'focused toast removal re-homes focus, never <body>');
  assert.match(toast, /useReducedMotion/, 'toast motion respects prefers-reduced-motion');
});
