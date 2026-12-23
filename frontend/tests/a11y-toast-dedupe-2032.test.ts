// Team4 2026-12-23 20:32 PKT — Toast dedupe class (18:32 residual:
// "Error toasts dedupe nahi — identical errors stack ho sakte hain").
// ToastProvider is app-wide; error/warning toasts persist until
// dismissed (08:32 timing fix), so repeating the same failing action
// stacked unbounded identical role="alert" nodes — each re-interrupting
// AT, each with the same "Dismiss notification: ..." label, filling
// the corner. Fix: an identical message+variant coalesces into the
// existing toast with a repeat count in the live text (so the repeat
// is still announced, not silently swallowed), same id (focus on its
// Dismiss is never unmounted), auto-dismiss timer restarted unless
// hover/focus is holding it. Blank messages never create an empty
// alert. Pure decisions in toastCore; wiring asserts Toast.tsx.
// Source/core evidence only — no real SR/device claim.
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

const stack = [
  { message: 'Network error while saving the answer', variant: 'error' },
  { message: 'Saved', variant: 'success' },
];

test('coalesce: identical message+variant reuses the existing toast', () => {
  assert.equal(typeof core.toastCoalesceIndex, 'function',
    'core must decide coalescing (pre-fix: every addToast stacked a new alert)');
  assert.equal(core.toastCoalesceIndex(stack, 'Network error while saving the answer', 'error'), 0);
  assert.equal(core.toastCoalesceIndex(stack, '  Network error while saving the answer  ', 'error'), 0,
    'surrounding whitespace must not defeat dedupe');
  assert.equal(core.toastCoalesceIndex(stack, 'Saved', 'success'), 1);
});

test('coalesce: different message or different variant stays separate', () => {
  assert.equal(core.toastCoalesceIndex(stack, 'Network error while starting scan', 'error'), -1,
    'a different failure is new information, never merged away');
  assert.equal(core.toastCoalesceIndex(stack, 'Saved', 'error'), -1,
    'same words, different severity = different announcement');
  assert.equal(core.toastCoalesceIndex([], 'Saved', 'success'), -1);
});

test('display: repeat count announced, single toast unchanged', () => {
  assert.equal(typeof core.toastDisplayMessage, 'function');
  assert.equal(core.toastDisplayMessage('Network error', 1), 'Network error');
  assert.equal(core.toastDisplayMessage('Network error', 2), 'Network error (repeated 2 times)',
    'live text must change so AT hears the repeat instead of silence');
  assert.equal(core.toastDisplayMessage('Network error', 5), 'Network error (repeated 5 times)');
  assert.equal(core.toastDisplayMessage('Network error', Number.NaN), 'Network error',
    'garbage count never reaches AT/visual');
});

test('blank: empty/whitespace message is not a toast', () => {
  assert.equal(typeof core.toastIsBlank, 'function');
  assert.equal(core.toastIsBlank(''), true, 'empty role=alert announces nothing, dismisses nothing');
  assert.equal(core.toastIsBlank('   '), true);
  assert.equal(core.toastIsBlank('Saved'), false);
});

test('wiring: addToast coalesces in place, blank dropped, timer held-aware', () => {
  assert.match(toast, /toastCoalesceIndex\(toastsRef\.current, message, variant\)/,
    'addToast must check the live stack before stacking');
  assert.match(toast, /toastIsBlank\(message\)/, 'blank guard wired');
  assert.match(toast, /count: existing\.count \+ 1/,
    'repeat increments the existing toast (same id: focused Dismiss never unmounts)');
  assert.match(toast, /toastDisplayMessage\(t\.message, t\.count\)/,
    'live node renders the repeat count');
  assert.doesNotMatch(toast, /\{t\.message\}<\/p>/,
    'raw message alone would swallow repeats silently');
});
