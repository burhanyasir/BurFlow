// Team4 2026-12-22 22:32 PKT — dashboard bell focus-loss on refresh.
// Residual from the 20:32 run: the bell popup stays open while
// DashShell polls the action inbox every 60s (useBackoffPolling) and
// load() also runs on open. If the menuitem a keyboard user is focused
// on is resolved meanwhile (someone else answers the customer, the
// follow-up clears), React unmounts that button and focus drops to
// <body> — the popup is still open but the keyboard user is silently
// back at the top of the page, and the next Tab restarts from scratch
// (WCAG 2.4.3 focus order). Same hole when the last item clears
// (empty state has no menuitem) and when a focused Retry unmounts
// because the refresh finally succeeded.
// Fix: track the focused menuitem (id + index) via focus capture;
// after a refresh, if that item is gone and focus really fell to
// <body>, re-home to the item that slid into its place (clamped to
// the new last item), or to the bell trigger when nothing is left.
// Never steal focus the user deliberately moved (trigger or anywhere
// else), and never re-home after the popup closed (item click /
// Escape / Tab already own focus then).
// Behavioural part: jsdom fixture proves unmount drops focus to body
// and drives the real re-home core the way the component does.
// Wiring part: shell.tsx source must mount that behaviour.
// jsdom evidence only — no real SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

let core: any = null;
try {
  core = await import('../src/hooks/menuKeyboardCore.ts');
} catch { /* asserted per-test */ }

const bellSlice = () => {
  const src = read('src/components/dash/shell.tsx');
  const bell = src.slice(src.indexOf('function ActionInboxBell'), src.indexOf('interface DashNavItem'));
  assert.ok(bell.length > 0, 'ActionInboxBell must exist in shell.tsx');
  return bell;
};

test('bell focus re-home core: same slot, clamped to new last, none left = null', () => {
  assert.ok(core, 'menuKeyboardCore must exist');
  assert.equal(typeof core.menuRehomeIndex, 'function',
    'core must export menuRehomeIndex (refresh unmount currently drops focus to <body>)');
  // Middle item resolved: the next item slides into its slot.
  assert.equal(core.menuRehomeIndex(1, 2), 1);
  // Last item resolved: clamp to the new last item, never past the end.
  assert.equal(core.menuRehomeIndex(2, 2), 1);
  assert.equal(core.menuRehomeIndex(0, 3), 0);
  // Nothing left (all caught up): null — caller re-homes to the trigger.
  assert.equal(core.menuRehomeIndex(0, 0), null);
  assert.equal(core.menuRehomeIndex(2, 0), null);
  // Nothing was focused: never invent a focus target.
  assert.equal(core.menuRehomeIndex(-1, 3), null);
});

test('bell focus re-home behaviour: unmount drops to body, re-home lands in-menu or on trigger (jsdom)', (t) => {
  assert.ok(core?.menuRehomeIndex, 'menuRehomeIndex must exist');
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const dom = new JSDOM(`<!doctype html><body>
    <button id="trigger" aria-haspopup="menu" aria-expanded="true">Needs your attention</button>
    <ul role="menu" aria-label="Needs your attention">
      <li role="none"><button role="menuitem" tabindex="-1" id="i1">Waiting</button></li>
      <li role="none"><button role="menuitem" tabindex="-1" id="i2">Unanswered</button></li>
      <li role="none"><button role="menuitem" tabindex="-1" id="i3">Follow-up</button></li>
    </ul></body>`);
  const doc = dom.window.document as Document;
  const items = () => [...doc.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
  // Keyboard user is on the middle item; the 60s poll resolves it.
  items()[1].focus();
  assert.equal(doc.activeElement?.id, 'i2');
  doc.getElementById('i2')!.closest('li')!.remove();
  // The gap itself: focus is lost to <body> while the popup stays open.
  assert.equal(doc.activeElement, doc.body,
    'unmounting the focused menuitem must be shown to drop focus to <body>');
  // Component re-home: same index in the refreshed list (i3 slid up).
  const idx = core.menuRehomeIndex(1, items().length);
  assert.notEqual(idx, null);
  items()[idx].focus();
  assert.equal(doc.activeElement?.id, 'i3', 'focus must land on the item that slid into the slot');
  // Last remaining items clear too: null -> trigger, not <body>.
  items()[1].closest('li')!.remove();
  items()[0].closest('li')!.remove();
  assert.equal(doc.activeElement, doc.body);
  assert.equal(core.menuRehomeIndex(1, items().length), null);
  (doc.getElementById('trigger') as HTMLElement).focus();
  assert.equal(doc.activeElement?.id, 'trigger',
    'all-caught-up must re-home to the bell, whose label now reads no items waiting');
});

test('bell focus re-home wiring: focused item tracked, refresh re-homes, no focus theft', () => {
  const src = read('src/components/dash/shell.tsx');
  const bell = bellSlice();
  assert.match(src, /menuRehomeIndex[^;]*from '[^']*hooks\/menuKeyboardCore'/,
    'component must use the tested re-home core, not a copy');
  // Focused menuitem identity is tracked as focus moves (id + index),
  // for inbox items and the error-state Retry alike.
  assert.match(bell, /onFocusCapture=/, 'root must capture focus to track the focused menuitem');
  assert.match(bell, /data-menu-focus-id=\{item\.id\}/,
    'inbox items must carry their id so a refresh can tell if the focused one vanished');
  assert.match(bell, /focusedMenuItemRef/, 'focused menuitem must be remembered across refreshes');
  // After a refresh: tracked item gone + focus fell to <body> -> re-home
  // in-menu via the core, trigger when nothing is left.
  assert.match(bell, /menuRehomeIndex\(tracked\.index, items\.length\)/,
    're-home target must come from the core');
  assert.match(bell, /document\.activeElement/,
    'must check where focus actually fell before re-homing');
  assert.match(bell, /active !== document\.body/,
    'must not steal focus the user deliberately moved elsewhere');
  // Closed popup owns no re-home: item click / Escape / Tab already
  // placed focus, and tracking is cleared on close.
  assert.match(bell, /if \(!open\) \{ focusedMenuItemRef\.current = null; return; \}/,
    'closing must clear tracking so a later refresh cannot steal focus');
  // Still-open popup, focused item still present (incl. reorder): the
  // tracked index is refreshed so a later removal clamps correctly.
  assert.match(bell, /tracked\.index =/,
    'tracked index must follow reorders while the item survives');
});
