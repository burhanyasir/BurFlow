// Team4 2026-12-22 12:32 PKT — LeadCaptureModal + ExitIntentPopup dialog audit.
// Residual from the 10:32 run (focusTrapCore fixed for dashboard Modal/Drawer):
// 1. LeadCaptureModal claimed aria-modal but had NO focus trap/restore, and
//    its full-screen backdrop was a <button> — the first tab stop was an
//    invisible full-screen "Close", then Tab walked the page behind the
//    modal; closing dropped focus to <body>.
// 2. ExitIntentPopup had no dialog role, no aria-modal, no Escape, no trap:
//    keyboard/SR users got no announcement it appeared and Tab kept walking
//    the landing page behind it.
// 3. Both swap form -> success view; the focused submit button unmounts, so
//    focus fell to <body> with the dialog still open.
// Fix: both panels run useFocusTrap (focusTrapCore), carry role="dialog"
// aria-modal + a name, tabIndex={-1} fallback, Escape dismisses, backdrop is
// a non-focusable aria-hidden layer, success view receives focus.
// Behavioural part: jsdom fixtures mirror the rendered panel DOM and drive
// the real trap core (wrap / pull-in / restore / backdrop exclusion).
// Wiring part: component source must actually mount that behaviour — the
// fixtures alone would pass against unfixed components, so both halves are
// asserted. jsdom evidence only — no real SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { activateFocusTrap, getFocusableElements } from '../src/hooks/focusTrapCore.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

let JSDOM: any = null;
try {
  JSDOM = createRequire(import.meta.url)('jsdom').JSDOM;
} catch {
  try {
    JSDOM = createRequire(import.meta.url)('../../engine/node_modules/jsdom').JSDOM;
  } catch { /* handled per-test below */ }
}

function setup(html: string) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
  return dom.window.document as Document;
}

function tab(doc: Document, shiftKey = false) {
  const e = new (doc.defaultView as any).KeyboardEvent('keydown', {
    key: 'Tab', shiftKey, bubbles: true, cancelable: true,
  });
  doc.dispatchEvent(e);
  return e;
}

// Mirrors LeadCaptureModal's panel after the fix: backdrop layer outside the
// panel, close X, email, name, submit, privacy link inside.
const LEAD = `
  <button id="opener">Save my result</button>
  <div class="fixed inset-0">
    <div id="backdrop" aria-hidden="true"></div>
    <div id="panel" role="dialog" aria-modal="true" aria-label="Save your result" tabindex="-1">
      <button id="close" aria-label="Close">x</button>
      <input id="email" type="email" />
      <input id="name" type="text" />
      <button id="submit" type="submit">Save my result</button>
      <a id="privacy" href="/privacy">Privacy Policy</a>
    </div>
  </div>
  <button id="behind">Behind modal</button>`;

// Mirrors ExitIntentPopup's panel after the fix.
const EXIT = `
  <a id="opener" href="/pricing">Pricing</a>
  <div class="fixed inset-0">
    <div id="panel" role="dialog" aria-modal="true" aria-labelledby="exit-intent-title" tabindex="-1">
      <button id="close" aria-label="Close">x</button>
      <h3 id="exit-intent-title">Don't lose another visitor</h3>
      <input id="url" type="text" />
      <input id="email" type="email" />
      <button id="submit" type="submit">Request my free review</button>
    </div>
  </div>
  <button id="behind">Behind popup</button>`;

test('lead modal behaviour: backdrop is never a tab stop, Tab wraps, close restores opener', (t) => {
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const doc = setup(LEAD);
  const panel = doc.getElementById('panel')!;
  const ids = getFocusableElements(panel).map((el) => el.id);
  assert.deepEqual(ids, ['close', 'email', 'name', 'submit', 'privacy'],
    'focusable set = panel controls only, no backdrop');

  doc.getElementById('opener')!.focus();
  const cleanup = activateFocusTrap(panel);
  doc.getElementById('privacy')!.focus();
  tab(doc);
  assert.equal(doc.activeElement?.id, 'close', 'Tab at last wraps inside, never to page behind');
  tab(doc, true);
  assert.equal(doc.activeElement?.id, 'privacy', 'Shift+Tab at first wraps to last');
  cleanup();
  assert.equal(doc.activeElement?.id, 'opener', 'close returns focus to the tool-page opener');
});

test('exit popup behaviour: unsolicited dialog takes focus, contains Tab, restores on dismiss', (t) => {
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const doc = setup(EXIT);
  const panel = doc.getElementById('panel')!;
  doc.getElementById('opener')!.focus();
  const cleanup = activateFocusTrap(panel);
  assert.equal(doc.activeElement?.id, 'close',
    'initial focus lands inside the popup (close first — unsolicited, no accidental typing)');
  doc.getElementById('submit')!.focus();
  tab(doc);
  assert.equal(doc.activeElement?.id, 'close', 'Tab wraps instead of walking the landing page');
  cleanup();
  assert.equal(doc.activeElement?.id, 'opener', 'dismiss returns focus where the visitor was');
});

test('success swap: focus is re-homed inside the still-open dialog, not <body>', (t) => {
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const doc = setup(LEAD);
  const panel = doc.getElementById('panel')!;
  const cleanup = activateFocusTrap(panel);
  doc.getElementById('submit')!.focus();
  // Form unmounts on success; component focuses the success view's Done
  // button (lead) / panel (exit). Simulate the re-home, then Tab must
  // still be contained.
  panel.innerHTML = '<button id="close" aria-label="Close">x</button><button id="done">Done</button>';
  doc.getElementById('done')!.focus();
  tab(doc);
  assert.equal(doc.activeElement?.id, 'close', 'Tab after success swap stays in dialog');
  cleanup();
});

test('LeadCaptureModal wiring: trap mounted, dialog on panel, backdrop not a button', () => {
  const src = read('src/components/LeadCaptureModal.tsx');
  assert.match(src, /useFocusTrap\(dialogRef, open\)/, 'focus trap must run while open');
  assert.match(src, /ref=\{dialogRef\}[\s\S]{0,200}role="dialog"[\s\S]{0,200}aria-modal="true"/,
    'role/aria-modal belong on the trapped panel');
  assert.match(src, /tabIndex=\{-1\}/, 'panel needs tabIndex -1 fallback target');
  assert.ok(!/<button[^>]*absolute inset-0/.test(src),
    'full-screen backdrop must not be a focusable button (first tab stop)');
  assert.match(src, /aria-hidden="true"[\s\S]{0,120}onClick=\{onClose\}|onClick=\{onClose\}[\s\S]{0,120}aria-hidden="true"/,
    'backdrop stays mouse-clickable but hidden from AT');
  assert.match(src, /doneRef\.current\?\.focus\(\)/, 'success view must receive focus');
});

test('ExitIntentPopup wiring: dialog semantics, trap, Escape, labelledby', () => {
  const src = read('src/components/landing/ExitIntentPopup.tsx');
  assert.match(src, /useFocusTrap\(dialogRef, isVisible\)/, 'focus trap must run while visible');
  assert.match(src, /ref=\{dialogRef\}[\s\S]{0,200}role="dialog"[\s\S]{0,200}aria-modal="true"/,
    'panel must be an aria-modal dialog');
  assert.match(src, /aria-labelledby="exit-intent-title"/, 'dialog named by its heading');
  assert.equal((src.match(/id="exit-intent-title"/g) ?? []).length, 2,
    'both form and success headings carry the label id (one rendered at a time)');
  assert.match(src, /tabIndex=\{-1\}/, 'panel needs tabIndex -1 fallback target');
  assert.match(src, /e\.key === 'Escape'/, 'Escape must dismiss the popup');
  assert.match(src, /dialogRef\.current\?\.focus\(\)/,
    'success swap must re-home focus to the panel');
});
