// Team4 2026-12-23 06:32 PKT — Dropdown / Popover / WorkspaceSwitcher
// menu keyboard pattern. Named next class in the 04:32 report: all three
// declared role="menu"/menuitem (WorkspaceSwitcher not even that) with no
// arrow-key/Escape pattern, aria-haspopup="true", every item in the Tab
// order, select unmounting the focused item (focus -> <body>), PopoverItem
// never closing its popover, and Dropdown/Popover wrapping the caller's
// <Button> trigger in another <button> (nested interactive elements).
// Fix: APG menu pattern via menuKeyboardCore (disabled-aware), Escape/Tab/
// select focus handling, single trigger element, current workspace exposed
// as menuitemradio. Behavioural part drives the real core in jsdom;
// wiring part asserts each component mounts that behaviour.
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

const core: any = await import('../src/hooks/menuKeyboardCore.ts');

test('disabled-aware core: arrows/Home/End skip disabled and wrap', () => {
  assert.equal(typeof core.nextEnabledMenuIndex, 'function',
    'core must offer disabled-aware navigation (pre-fix: none)');
  assert.equal(typeof core.menuOpenEnabledIndex, 'function',
    'core must offer disabled-aware open focus (pre-fix: none)');
  const en = [true, true, false, true]; // Profile, Settings, Disabled, Delete
  assert.equal(core.nextEnabledMenuIndex('ArrowDown', 1, en), 3, 'skips disabled');
  assert.equal(core.nextEnabledMenuIndex('ArrowDown', 3, en), 0, 'wraps');
  assert.equal(core.nextEnabledMenuIndex('ArrowUp', 0, en), 3, 'wraps upward');
  assert.equal(core.nextEnabledMenuIndex('ArrowUp', 3, en), 1, 'skips disabled upward');
  assert.equal(core.nextEnabledMenuIndex('Home', 3, en), 0);
  assert.equal(core.nextEnabledMenuIndex('End', 0, en), 3);
  assert.equal(core.nextEnabledMenuIndex('ArrowDown', -1, en), 0, 'no focus: Down enters first enabled');
  assert.equal(core.nextEnabledMenuIndex('ArrowUp', -1, en), 3, 'no focus: Up enters last enabled');
  assert.equal(core.nextEnabledMenuIndex('Tab', 1, en), null);
  assert.equal(core.nextEnabledMenuIndex('a', 1, en), null);
  const lead = [false, true, true, false];
  assert.equal(core.nextEnabledMenuIndex('Home', 2, lead), 1, 'Home = first ENABLED');
  assert.equal(core.nextEnabledMenuIndex('End', 1, lead), 2, 'End = last ENABLED');
  assert.equal(core.nextEnabledMenuIndex('ArrowDown', 0, [false, false]), null, 'all disabled');
  assert.equal(core.nextEnabledMenuIndex('ArrowDown', 0, []), null, 'empty');
  assert.equal(core.menuOpenEnabledIndex('ArrowDown', lead), 1);
  assert.equal(core.menuOpenEnabledIndex('ArrowUp', lead), 2);
  assert.equal(core.menuOpenEnabledIndex('Enter', lead), null, 'Enter/Space keep native toggle');
  assert.equal(core.menuOpenEnabledIndex('ArrowDown', [false]), null);
});

test('menu behaviour: core-driven arrows move real DOM focus past disabled', (t) => {
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  const dom = new JSDOM(`<!doctype html><body>
    <button id="trigger" aria-haspopup="menu" aria-expanded="true">Open</button>
    <div role="menu" aria-labelledby="trigger">
      <button role="menuitem" tabindex="-1" id="profile">Profile</button>
      <button role="menuitem" tabindex="-1" id="settings">Settings</button>
      <button role="menuitem" tabindex="-1" id="disabled" disabled>Disabled</button>
      <button role="menuitem" tabindex="-1" id="delete">Delete</button>
    </div></body>`);
  const doc = dom.window.document as Document;
  const items = [...doc.querySelectorAll('[role="menuitem"]')] as HTMLButtonElement[];
  const enabled = items.map((el) => !el.disabled);
  const press = (key: string) => {
    const current = items.indexOf(doc.activeElement as HTMLButtonElement);
    const next = core.nextEnabledMenuIndex(key, current, enabled);
    if (next !== null) items[next].focus();
  };
  items[core.menuOpenEnabledIndex('ArrowDown', enabled)].focus();
  assert.equal(doc.activeElement?.id, 'profile', 'ArrowDown on trigger lands on first enabled');
  press('ArrowDown'); assert.equal(doc.activeElement?.id, 'settings');
  press('ArrowDown'); assert.equal(doc.activeElement?.id, 'delete', 'disabled skipped, never focused');
  press('ArrowDown'); assert.equal(doc.activeElement?.id, 'profile', 'wraps, never out of menu');
  press('ArrowUp'); assert.equal(doc.activeElement?.id, 'delete');
  press('Home'); assert.equal(doc.activeElement?.id, 'profile');
  press('End'); assert.equal(doc.activeElement?.id, 'delete');
});

for (const [name, rel] of [
  ['Dropdown', 'src/components/ui/Dropdown.tsx'],
  ['Popover', 'src/components/ui/Popover.tsx'],
] as const) {
  test(`${name} wiring: APG menu pattern, single trigger, focus restored`, () => {
    const src = read(rel);
    assert.match(src, /aria-haspopup="menu"/, 'trigger must announce a menu, not generic popup');
    assert.doesNotMatch(src, /aria-haspopup="true"/);
    assert.match(src, /from '[^']*hooks\/menuKeyboardCore'/, 'must use tested core, not a copy');
    assert.match(src, /nextEnabledMenuIndex\(/, 'arrow/Home/End via core');
    assert.match(src, /menuOpenEnabledIndex\(/, 'trigger ArrowDown/Up opens onto an item');
    assert.match(src, /e\.key === 'Escape'[\s\S]{0,200}focusTrigger\(\)/,
      'Escape closes and returns focus to trigger, not <body>');
    assert.match(src, /e\.key === 'Tab'[\s\S]{0,200}focusTrigger\(\)/,
      'Tab closes and continues from trigger');
    assert.match(src, /tabIndex=\{-1\}/, 'items out of Tab order (roving via arrows)');
    assert.match(src, /aria-labelledby=\{triggerId\}/, 'menu named by its trigger');
    assert.match(src, /cloneElement\(/, 'caller trigger element gets the props — no nested <button>');
    assert.doesNotMatch(src, /<button[^>]*onClick=\{\(\) => setOpen\(!open\)\}[^>]*>\{trigger\}<\/button>/,
      'pre-fix nested-button wrapper must be gone');
  });
}

test('Dropdown wiring: select closes + restores focus before onClick', () => {
  const src = read('src/components/ui/Dropdown.tsx');
  assert.match(src, /setOpen\(false\);\s*\n\s*focusTrigger\(\);\s*\n\s*item\.onClick\?\.\(\)/,
    'selecting must not drop focus to <body> under the caller handler');
});

test('Popover wiring: PopoverItem closes popover and restores focus', () => {
  const src = read('src/components/ui/Popover.tsx');
  assert.match(src, /createContext/, 'item needs a close channel to its popover');
  assert.match(src, /closeAndRestore\?\.\(\)/, 'PopoverItem select must close (pre-fix: stayed open)');
});

test('WorkspaceSwitcher wiring: menu semantics, current value, keyboard', () => {
  const src = read('src/components/dashboard/WorkspaceSwitcher.tsx');
  assert.match(src, /aria-haspopup="menu"/);
  assert.doesNotMatch(src, /aria-haspopup="true"/);
  assert.match(src, /aria-controls=\{menuId\}/, 'trigger points at its menu');
  assert.match(src, /role="menu"/, 'option list is a menu');
  assert.match(src, /role="menuitemradio"/, 'workspaces are a single-choice set');
  assert.match(src, /aria-checked=\{entry\.kind === 'current'\}/,
    'current workspace reaches AT, not only bold + check icon');
  assert.match(src, /aria-label=\{`Switch workspace, currently \\u2068\$\{tenant\.name\}\\u2069`\}/,
    'trigger names current workspace (aria-label overrode the visible name)');
  assert.match(src, /from '[^']*hooks\/menuKeyboardCore'/);
  assert.match(src, /nextEnabledMenuIndex\(/);
  assert.match(src, /menuOpenEnabledIndex\(/);
  assert.match(src, /e\.key === 'Escape'[\s\S]{0,200}triggerRef\.current\?\.focus\(\)/);
  assert.match(src, /e\.key === 'Tab'[\s\S]{0,200}triggerRef\.current\?\.focus\(\)/);
  assert.match(src, /tabIndex=\{-1\}/);
});
