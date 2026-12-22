// Team4 2026-12-22 10:32 PKT — dashboard Modal/Drawer keyboard-flow audit.
// Previous run only did a static grep on the dashboard; this is the first
// behavioural test of useFocusTrap (via its framework-free core).
// Audit findings (reproduce-first, against the verbatim-extracted logic):
// 1. No focus restore: closing a modal/drawer dropped keyboard focus to
//    <body>; the owner had to tab from the top of the dashboard again
//    (WCAG 2.4.3 Focus Order).
// 2. Trap only wrapped at first/last: if focus sat outside the dialog
//    (body after a click on the backdrop, container itself, a control
//    that was just removed), Tab walked into the page behind the
//    aria-modal dialog instead of being pulled back inside.
// 3. Hidden controls counted as focusable: display:none / [hidden] /
//    aria-hidden / input[type=hidden] elements could receive the
//    initial focus or become the wrap target — invisible focus.
// 4. A dialog with no focusable children let Tab escape to the page
//    behind it; nothing held focus inside.
// Fix lives in src/hooks/focusTrapCore.ts; Modal/Drawer containers get
// tabIndex={-1} as the fallback focus target (not a tab stop).
// jsdom evidence only — no real SR/device claim. jsdom is borrowed from
// engine/node_modules (frontend has no test deps); the suite skips with
// a reason if it is unavailable rather than passing silently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { activateFocusTrap, getFocusableElements } from '../src/hooks/focusTrapCore.ts';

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

const DIALOG = `
  <button id="opener">Open</button>
  <div id="dialog" role="dialog" aria-modal="true" tabindex="-1">
    <button id="close">Close</button>
    <input id="field" />
    <button id="save">Save</button>
  </div>
  <button id="behind">Behind modal</button>`;

test('focus trap: initial focus, wrap both ways, restore on close', (t) => {
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const doc = setup(DIALOG);
  const opener = doc.getElementById('opener')!;
  opener.focus();
  const cleanup = activateFocusTrap(doc.getElementById('dialog')!);
  assert.equal(doc.activeElement?.id, 'close', 'initial focus = first focusable');

  doc.getElementById('save')!.focus();
  tab(doc);
  assert.equal(doc.activeElement?.id, 'close', 'Tab at last wraps to first');

  tab(doc, true);
  assert.equal(doc.activeElement?.id, 'save', 'Shift+Tab at first wraps to last');

  cleanup();
  assert.equal(doc.activeElement?.id, 'opener',
    'closing returns focus to the opener, not <body>');
});

test('focus trap: Tab from outside the dialog is pulled back inside', (t) => {
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const doc = setup(DIALOG);
  const cleanup = activateFocusTrap(doc.getElementById('dialog')!);

  (doc.activeElement as HTMLElement).blur();
  assert.equal(doc.activeElement, doc.body);
  tab(doc);
  assert.equal(doc.activeElement?.id, 'close', 'Tab from body enters at first');

  doc.getElementById('behind')!.focus();
  tab(doc, true);
  assert.equal(doc.activeElement?.id, 'save', 'Shift+Tab from outside enters at last');
  cleanup();
});

test('focus trap: hidden controls are not focusable targets', (t) => {
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const doc = setup(`
    <div id="dialog" role="dialog" aria-modal="true" tabindex="-1">
      <button id="ghost" style="display:none">Ghost</button>
      <span hidden><button id="hidden-attr">Hidden</button></span>
      <span aria-hidden="true"><button id="aria-hidden">Aria</button></span>
      <input id="secret" type="hidden" />
      <button id="real">Real</button>
    </div>`);
  const dialog = doc.getElementById('dialog')!;
  assert.deepEqual(getFocusableElements(dialog).map((el) => el.id), ['real']);
  const cleanup = activateFocusTrap(dialog);
  assert.equal(doc.activeElement?.id, 'real', 'initial focus skips hidden controls');
  cleanup();
});

test('focus trap: dialog with no focusable children holds focus', (t) => {
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const doc = setup(`
    <button id="opener">Open</button>
    <div id="dialog" role="dialog" aria-modal="true" tabindex="-1"><p>Loading…</p></div>
    <button id="behind">Behind modal</button>`);
  doc.getElementById('opener')!.focus();
  const cleanup = activateFocusTrap(doc.getElementById('dialog')!);
  assert.equal(doc.activeElement?.id, 'dialog', 'container itself takes focus');
  const e = tab(doc);
  assert.equal(e.defaultPrevented, true, 'Tab cannot escape an empty dialog');
  assert.equal(doc.activeElement?.id, 'dialog');
  cleanup();
  assert.equal(doc.activeElement?.id, 'opener', 'restore still works');
});
