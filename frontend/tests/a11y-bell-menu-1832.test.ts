// Team4 2026-12-22 18:32 PKT — dashboard bell ("Needs your attention")
// inbox menu. Residual from the 16:32 run: the popup already carried
// role="menu" + role="menuitem" but no ArrowUp/Down/Home/End navigation
// (items only reachable by Tab, every item a separate tab stop), the
// trigger said aria-haspopup="true" (not "menu") with no aria-controls,
// ArrowDown on the closed trigger did nothing, and the error-state
// Retry button sat inside role="menu" without a menuitem role, so it
// was outside the menu pattern entirely.
// Fix: same APG menu pattern as OwnerChoiceMenu via menuKeyboardCore —
// aria-haspopup="menu" + aria-controls, roving tabindex=-1 items,
// trigger ArrowDown/Up opens onto first/last item, arrows wrap,
// Home/End jump, Tab closes and continues from the trigger, Retry is a
// menuitem so the error state is keyboard-reachable the same way.
// Behavioural part: jsdom fixture drives the real keyboard core the way
// the component queries [role="menuitem"] at key time.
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

test('bell menu behaviour: core-driven arrows move real DOM focus and wrap', (t) => {
  assert.ok(core, 'menuKeyboardCore must exist');
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const dom = new JSDOM(`<!doctype html><body>
    <button id="trigger" aria-haspopup="menu" aria-expanded="true" aria-controls="bell-menu">Needs your attention</button>
    <div id="bell-menu" role="menu" aria-label="Needs your attention">
      <button role="menuitem" tabindex="-1" id="i1">Waiting for you</button>
      <button role="menuitem" tabindex="-1" id="i2">Unanswered question</button>
      <button role="menuitem" tabindex="-1" id="i3">Follow-up</button>
    </div></body>`);
  const doc = dom.window.document as Document;
  // The component queries items at key time (the inbox list refreshes
  // while open), so the fixture does the same instead of caching refs.
  const press = (key: string) => {
    const items = [...doc.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
    const current = items.indexOf(doc.activeElement as HTMLElement);
    const next = core.nextMenuIndex(key, current, items.length);
    if (next !== null) items[next].focus();
  };
  // Opening from the trigger (focus still on it, current index -1):
  // ArrowDown enters at first, ArrowUp at last (no current-value item
  // in this menu, unlike the owner radio menus).
  assert.equal(core.menuOpenFocusIndex('ArrowDown', -1, 3), 0);
  assert.equal(core.menuOpenFocusIndex('ArrowUp', -1, 3), 2);
  (doc.getElementById('trigger') as HTMLElement).focus();
  press('ArrowDown');
  assert.equal(doc.activeElement?.id, 'i1', 'Down from trigger enters at first item');
  press('ArrowDown');
  assert.equal(doc.activeElement?.id, 'i2');
  press('ArrowDown');
  press('ArrowDown');
  assert.equal(doc.activeElement?.id, 'i1', 'wraps past the end, never out of the menu');
  press('ArrowUp');
  assert.equal(doc.activeElement?.id, 'i3', 'wraps past the start');
  press('Home');
  assert.equal(doc.activeElement?.id, 'i1');
  press('End');
  assert.equal(doc.activeElement?.id, 'i3');
  assert.equal(core.nextMenuIndex('Tab', 1, 3), null, 'Tab is not menu navigation (caller closes)');
});

test('bell menu behaviour: error state single Retry item stays put under arrows', (t) => {
  assert.ok(core, 'menuKeyboardCore must exist');
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const dom = new JSDOM(`<!doctype html><body>
    <div role="menu" aria-label="Needs your attention">
      <button role="menuitem" tabindex="-1" id="retry">Retry</button>
    </div></body>`);
  const doc = dom.window.document as Document;
  const items = [...doc.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
  items[0].focus();
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
    const next = core.nextMenuIndex(key, 0, items.length);
    if (next !== null) items[next].focus();
    assert.equal(doc.activeElement?.id, 'retry', `${key} with one item keeps focus on Retry`);
  }
});

test('bell menu wiring: trigger announces menu + controls, items rove', () => {
  const src = read('src/components/dash/shell.tsx');
  const bell = src.slice(src.indexOf('function ActionInboxBell'), src.indexOf('interface DashNavItem'));
  assert.ok(bell.length > 0, 'ActionInboxBell must exist in shell.tsx');
  assert.match(bell, /aria-haspopup="menu"/,
    'trigger must announce a menu, not aria-haspopup="true"');
  assert.doesNotMatch(bell, /aria-haspopup="true"/, 'generic haspopup must be gone');
  assert.match(bell, /aria-expanded=\{open\}/, 'trigger must announce open/closed');
  // 20:32: aria-controls is conditional — loading/empty states render
  // no menu, so the reference must not dangle then.
  assert.match(bell, /aria-controls=\{hasMenu \? menuId : undefined\}/,
    'trigger must point at its menu when one is rendered');
  assert.match(bell, /id=\{menuId\}/, 'menu must carry the id the trigger controls');
  assert.match(bell, /role="menuitem"\s*\n\s*tabIndex=\{-1\}/,
    'inbox items must be roving (tabIndex -1), not one tab stop each');
});

test('bell menu wiring: core navigation, trigger-arrow open, Tab close, Retry menuitem', () => {
  const src = read('src/components/dash/shell.tsx');
  const bell = src.slice(src.indexOf('function ActionInboxBell'), src.indexOf('interface DashNavItem'));
  assert.match(src, /from '[^']*hooks\/menuKeyboardCore'/,
    'component must use the tested keyboard core, not a copy');
  assert.match(bell, /nextMenuIndex\(/, 'arrow/Home/End handling must use the core');
  assert.match(bell, /menuOpenFocusIndex\(/, 'trigger-arrow opening must use the core');
  assert.match(bell, /querySelectorAll<HTMLElement>\('\[role="menuitem"\]'\)/,
    'items must be queried at key time (list refreshes while open)');
  assert.match(bell, /e\.key === 'Tab' && open[\s\S]{0,400}triggerRef\.current\?\.focus\(\)/,
    'Tab must close and continue from the trigger, not the unmounting item');
  assert.match(bell, /e\.key === 'Escape'[\s\S]{0,120}triggerRef\.current\?\.focus\(\)/,
    'Escape must keep closing with focus restored to the bell');
  assert.match(bell, /<button role="menuitem" tabIndex=\{-1\} onClick=\{load\}/,
    'error-state Retry must be a menuitem so arrows reach it like any item');
});
