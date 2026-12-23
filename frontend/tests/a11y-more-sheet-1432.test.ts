// Team4 2026-12-22 14:32 PKT — dashboard shell overlay focus audit.
// Residual from the 12:32 run: the mobile "More" sheet in dash/shell.tsx
// had the same pattern LeadCaptureModal had — full-screen backdrop was a
// <button aria-label="Close menu"> (first tab stop, invisible), opening
// never moved focus into the sheet, closing dropped focus to <body>, and
// aria-modal="false" understated a backdrop that blocks the whole page.
// Same class in the same file: bell inbox Escape unmounted the focused
// menu item (focus -> <body>), and mobile search Escape only cleared the
// text, leaving the auto-focused input open with no keyboard exit path
// back to its toggle.
// Fix: sheet panel runs useFocusTrap (focusTrapCore), aria-modal="true",
// tabIndex={-1}, backdrop is a mouse-only aria-hidden layer, body scroll
// locked while open, sheet closes if viewport grows to desktop (md:hidden
// would otherwise trap focus in an invisible panel). Bell/search Escape
// closes and restores focus to the trigger.
// Behavioural part: jsdom fixture mirrors the sheet DOM and drives the
// real trap core. Wiring part: shell source must mount that behaviour.
// jsdom evidence only — no real SR/device claim.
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

// Mirrors the More sheet after the fix: backdrop layer outside the panel,
// close X first, then section links, help/contact last; bottom nav behind.
const SHEET = `
  <main><button id="behind">Dashboard page</button></main>
  <div id="backdrop" aria-hidden="true"></div>
  <div id="panel" role="dialog" aria-modal="true" aria-label="All dashboard sections" tabindex="-1">
    <button id="close" aria-label="Close menu">x</button>
    <a id="setup" href="/dashboard/setup">Set up</a>
    <a id="settings" href="/dashboard/settings">Settings</a>
    <a id="help" href="/docs">Help &amp; guides</a>
    <a id="contact" href="/contact">Contact us</a>
  </div>
  <nav aria-label="Dashboard"><button id="more">More</button></nav>`;

test('more sheet behaviour: backdrop never a tab stop, focus in, Tab wraps, close restores More', (t) => {
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const doc = setup(SHEET);
  const panel = doc.getElementById('panel')!;
  const ids = getFocusableElements(panel).map((el) => el.id);
  assert.deepEqual(ids, ['close', 'setup', 'settings', 'help', 'contact'],
    'focusable set = sheet controls only, no backdrop, no bottom nav');

  doc.getElementById('more')!.focus();
  const cleanup = activateFocusTrap(panel);
  assert.equal(doc.activeElement?.id, 'close',
    'opening moves focus into the sheet (was: stayed on More, sheet unannounced)');
  doc.getElementById('contact')!.focus();
  tab(doc);
  assert.equal(doc.activeElement?.id, 'close', 'Tab at last wraps inside, never to page behind');
  tab(doc, true);
  assert.equal(doc.activeElement?.id, 'contact', 'Shift+Tab at first wraps to last');
  cleanup();
  assert.equal(doc.activeElement?.id, 'more', 'close returns focus to the More button, not <body>');
});

test('more sheet wiring: trap mounted, modal panel, backdrop not a button, desktop guard', () => {
  const src = read('src/components/dash/shell.tsx');
  assert.match(src, /useFocusTrap\(moreSheetRef, moreOpen\)/,
    'focus trap must run while the sheet is open');
  assert.match(src, /ref=\{moreSheetRef\}[\s\S]{0,200}role="dialog"[\s\S]{0,200}aria-modal="true"/,
    'sheet panel must be an aria-modal dialog (backdrop blocks the page)');
  assert.ok(!/aria-modal="false"/.test(src), 'aria-modal=false understated the blocking backdrop');
  assert.ok(!/<button[^>]*fixed inset-0/.test(src),
    'full-screen backdrop must not be a focusable button (first tab stop)');
  assert.match(src, /aria-hidden="true"[\s\S]{0,160}onClick=\{\(\) => setMoreOpen\(false\)\}/,
    'backdrop stays mouse-clickable but hidden from AT');
  assert.match(src, /matchMedia\('\(min-width: 768px\)'\)/,
    'growing to desktop must close the md:hidden sheet instead of trapping invisible focus');
  assert.match(src, /useBodyScrollLock\(moreOpen\)/,
    'page behind the modal sheet must not scroll (shared refcounted lock, team4 2026-12-23)');
});

test('bell + mobile search wiring: Escape closes and restores trigger focus', () => {
  const src = read('src/components/dash/shell.tsx');
  assert.match(src, /triggerRef\.current\?\.focus\(\)/,
    'bell Escape must return focus to the bell, not drop it to <body>');
  assert.match(src, /mobileSearchToggleRef\.current\?\.focus\(\)/,
    'mobile search Escape must close and return focus to its toggle');
});
