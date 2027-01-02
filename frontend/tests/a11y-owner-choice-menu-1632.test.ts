// Team4 2026-12-22 16:32 PKT — OwnerAdminPanel Plan/Status dropdowns.
// Residual from the 14:32 run: both per-tenant custom dropdowns had no
// aria-expanded/aria-haspopup, no Escape/outside-click close, and the
// current plan/status was only a visual check + bold, so a screen reader
// got a bare "Plan"/"Status" button (identical on every tenant row, with
// no current value) and no way to tell which option was already active.
// Selecting an option also unmounted the focused button (focus -> <body>,
// then a confirm() dialog on top of that).
// Fix: one OwnerChoiceMenu (menu-button pattern) for both — trigger names
// the tenant + current value, aria-haspopup="menu"/expanded/controls,
// role="menu" + menuitemradio/aria-checked for the current option,
// Arrow/Home/End navigation via menuKeyboardCore, Escape/outside-click
// close (Escape + select restore trigger focus, outside-click does not
// steal it), Tab closes and continues from the trigger.
// Behavioural part: jsdom fixture drives the real keyboard core.
// Wiring part: OwnerAdminPanel source must mount that behaviour.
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
} catch { /* asserted per-test: missing core is the pre-fix state */ }

test('menu keyboard core: arrows wrap, Home/End jump, other keys ignored', () => {
  assert.ok(core, 'menuKeyboardCore must exist (pre-fix: no keyboard pattern at all)');
  const { nextMenuIndex, menuOpenFocusIndex } = core;
  assert.equal(nextMenuIndex('ArrowDown', 0, 4), 1);
  assert.equal(nextMenuIndex('ArrowDown', 3, 4), 0, 'ArrowDown at last wraps to first');
  assert.equal(nextMenuIndex('ArrowUp', 0, 4), 3, 'ArrowUp at first wraps to last');
  assert.equal(nextMenuIndex('ArrowUp', 2, 4), 1);
  assert.equal(nextMenuIndex('Home', 2, 4), 0);
  assert.equal(nextMenuIndex('End', 1, 4), 3);
  assert.equal(nextMenuIndex('ArrowDown', -1, 4), 0, 'no item focused: Down enters at first');
  assert.equal(nextMenuIndex('ArrowUp', -1, 4), 3, 'no item focused: Up enters at last');
  assert.equal(nextMenuIndex('Tab', 1, 4), null, 'Tab is not menu navigation');
  assert.equal(nextMenuIndex('a', 1, 4), null);
  assert.equal(nextMenuIndex('ArrowDown', 0, 0), null, 'empty menu: nothing to focus');
  // Opening from the trigger lands on the current value (radio menu),
  // falling back to first/last when the current value is not an option.
  assert.equal(menuOpenFocusIndex('ArrowDown', 2, 4), 2);
  assert.equal(menuOpenFocusIndex('ArrowUp', 2, 4), 2);
  assert.equal(menuOpenFocusIndex('ArrowDown', -1, 4), 0);
  assert.equal(menuOpenFocusIndex('ArrowUp', -1, 4), 3);
  assert.equal(menuOpenFocusIndex('Enter', 2, 4), null);
});

test('menu behaviour: core-driven arrows move real DOM focus and wrap', (t) => {
  assert.ok(core, 'menuKeyboardCore must exist');
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const dom = new JSDOM(`<!doctype html><body>
    <button id="trigger" aria-haspopup="menu" aria-expanded="true">Plan</button>
    <div role="menu" aria-label="Plan for WagBreeze">
      <button role="menuitemradio" aria-checked="false" id="free">Free</button>
      <button role="menuitemradio" aria-checked="true" id="pro">Pro</button>
      <button role="menuitemradio" aria-checked="false" id="adv">Advanced</button>
    </div></body>`);
  const doc = dom.window.document as Document;
  const items = [...doc.querySelectorAll('[role="menuitemradio"]')] as HTMLElement[];
  const press = (key: string) => {
    const current = items.indexOf(doc.activeElement as HTMLElement);
    const next = core.nextMenuIndex(key, current, items.length);
    if (next !== null) items[next].focus();
  };
  items[1].focus(); // current option, where opening lands
  press('ArrowDown');
  assert.equal(doc.activeElement?.id, 'adv');
  press('ArrowDown');
  assert.equal(doc.activeElement?.id, 'free', 'wraps past the end, never out of the menu');
  press('ArrowUp');
  assert.equal(doc.activeElement?.id, 'adv', 'wraps past the start');
  press('Home');
  assert.equal(doc.activeElement?.id, 'free');
  press('End');
  assert.equal(doc.activeElement?.id, 'adv');
  assert.equal(doc.querySelector('[aria-checked="true"]')?.id, 'pro',
    'current option is exposed to AT, not only bold + check icon');
});

test('owner menu wiring: trigger state, radio options, tenant + current value named', () => {
  const src = read('src/pages/admin/owner/AdminCommandCentre.tsx'); // menu moved with the powers, 2027-01-02
  assert.match(src, /aria-haspopup="menu"/, 'trigger must announce a menu');
  assert.match(src, /aria-expanded=\{open\}/, 'trigger must announce open/closed');
  assert.match(src, /aria-controls=\{menuId\}/, 'trigger must point at its menu');
  assert.match(src, /role="menu"/, 'option list must be a menu');
  assert.match(src, /role="menuitemradio"/, 'options are a single-choice set');
  assert.match(src, /aria-checked=\{isCurrent\}/, 'current option must reach AT');
  assert.match(src, /ariaLabel=\{`Plan for \\u2068\$\{t\.name\}\\u2069, currently \$\{planLabel\(t\.plan\)\}`\}/,
    'every row said only "Plan": trigger must name tenant + current plan');
  assert.match(src, /ariaLabel=\{`Status for \\u2068\$\{t\.name\}\\u2069, currently \$\{statusLabel\(t\.subscriptionStatus\)\}`\}/,
    'every row said only "Status": trigger must name tenant + current status');
});

test('owner menu wiring: Escape/outside close, focus restore, core navigation', () => {
  const src = read('src/pages/admin/owner/AdminCommandCentre.tsx'); // menu moved with the powers, 2027-01-02
  assert.match(src, /from '[^']*hooks\/menuKeyboardCore'/,
    'component must use the tested keyboard core, not a copy');
  assert.match(src, /nextMenuIndex\(/, 'arrow/Home/End handling must use the core');
  assert.match(src, /menuOpenFocusIndex\(/, 'opening focus must use the core');
  assert.match(src, /e\.key === 'Escape'[\s\S]{0,160}triggerRef\.current\?\.focus\(\)/,
    'Escape must close and return focus to the trigger, not <body>');
  assert.match(src, /rootRef\.current && !rootRef\.current\.contains\(e\.target as Node\)/,
    'outside click must close the menu');
  assert.match(src, /onOpenChange\(false\);\s*\n\s*triggerRef\.current\?\.focus\(\);\s*\n\s*onSelect\(/,
    'selecting must restore trigger focus before onSelect (confirm dialog / unmount)');
});
