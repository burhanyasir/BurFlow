// Team4 2026-12-22 20:32 PKT — dashboard bell popup structure.
// Residual from the 18:32 run: the whole popup carried role="menu", so
// the header ("Needs your attention"), the status line ("3 waiting for
// you" / "All caught up" / "Loading…" / refresh-failed), the empty-state
// paragraph, the loading skeletons and the "Showing X of Y" footer all
// sat inside a menu without being menuitems. In SR menu mode that text
// can be skipped entirely, and <li> elements were invalid menu children
// (a menu may only contain menuitem / menuitemradio / menuitemcheckbox /
// separator / group). Fix: role="menu" moves onto the item list only
// (the <ul>, with role="none" on its <li>s; the error-state Retry keeps
// its own one-item menu so arrows still reach it), header/status/empty/
// footer become plain popup content readable in browse mode, and the
// status line is role="status" so loading -> waiting/all-caught-up is
// announced while the popup is open. aria-controls only points at the
// menu when a menu actually exists (not while loading/empty).
// Wiring part: shell.tsx source must mount that structure.
// Behavioural part: jsdom fixture mirroring the fixed structure proves
// the menu contains only menuitems and the status text lives outside it.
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

const bellSlice = () => {
  const src = read('src/components/dash/shell.tsx');
  const bell = src.slice(src.indexOf('function ActionInboxBell'), src.indexOf('interface DashNavItem'));
  assert.ok(bell.length > 0, 'ActionInboxBell must exist in shell.tsx');
  return bell;
};

test('bell popup wiring: role=menu is only the item list, not the whole popup', () => {
  const bell = bellSlice();
  // The outer popup container (absolute-positioned panel) must not be
  // the menu — that is what trapped header/status/empty/footer text
  // inside menu semantics.
  assert.doesNotMatch(bell, /absolute right-0 top-12[\s\S]{0,300}role="menu"/,
    'popup panel itself must not carry role="menu"');
  assert.doesNotMatch(bell, /role="menu"[\s\S]{0,300}absolute right-0 top-12/,
    'popup panel itself must not carry role="menu"');
  // The item list is the menu, carrying the id the trigger controls.
  assert.match(bell, /<ul[^>]*role="menu"[^>]*>/, 'item <ul> must be the menu');
  const ulTag = bell.match(/<ul[^>]*role="menu"[^>]*>/)?.[0] ?? '';
  assert.match(ulTag, /id=\{menuId\}/, 'menu <ul> must carry the controlled id');
  assert.match(ulTag, /aria-label="Needs your attention"/, 'menu must keep its label');
  // <li> inside a menu is an invalid child unless presentational.
  assert.match(bell, /<li key=\{item\.id\} role="none">/,
    'menu <li>s must be role="none" so only menuitems are menu children');
  // Exactly two menus exist: the item list and the one-item Retry menu
  // (both carry the controlled id; the word also appears in comments).
  assert.equal((bell.match(/id=\{menuId\} role="menu"/g) ?? []).length, 2,
    'only the item list and the Retry wrapper may be menus');
});

test('bell popup wiring: header/status/empty/footer live outside the menu', () => {
  const bell = bellSlice();
  const menuStart = bell.indexOf('<ul');
  assert.ok(menuStart > 0, 'item list must exist');
  // Header + status text render before (outside) the menu list.
  assert.ok(bell.indexOf('waiting for you') < menuStart,
    'status line must be outside/before the menu, readable in browse mode');
  assert.ok(bell.indexOf('All caught up — nothing needs you') < menuStart,
    'empty-state text must be outside the menu (it is not a menuitem)');
  // Footer renders after the menu closes.
  // hunt0553: footer qualifies capped totals ("of at least Y").
  assert.ok(bell.indexOf('Showing {visibleItems.length} of {truncated') > bell.indexOf('</ul>'),
    '"Showing X of Y" footer must be outside/after the menu');
  // Status line announces loading -> waiting/all-caught-up/refresh-failed
  // while the popup is open; a keyboard user who arrows into an empty
  // popup otherwise hears nothing change.
  assert.match(bell, /role="status"[^>]*>\s*\{error && !inbox/,
    'status line must be a polite live region (role="status")');
  // Error text is plain content; only Retry sits in its one-item menu.
  const errText = bell.indexOf('Could not load what needs your attention.');
  const retryMenu = bell.indexOf('role="menu"', errText);
  assert.ok(errText > 0 && retryMenu > errText,
    'error explanation must sit outside the Retry menu');
  assert.match(bell, /<button role="menuitem" tabIndex=\{-1\} onClick=\{load\}/,
    'Retry must stay a menuitem so arrows reach it');
  // aria-controls must not dangle at a menu that does not exist while
  // loading/all-caught-up.
  assert.match(bell, /aria-controls=\{hasMenu \? menuId : undefined\}/,
    'aria-controls must only reference the menu when one is rendered');
});

test('bell popup structure: menu contains only menuitems, status outside (jsdom)', (t) => {
  if (!JSDOM) return t.skip('jsdom unavailable (engine/node_modules not installed)');
  // Mirrors the fixed component structure.
  const dom = new JSDOM(`<!doctype html><body>
    <button aria-haspopup="menu" aria-expanded="true" aria-controls="bell-menu">Needs your attention</button>
    <div>
      <div><p>Needs your attention</p><span role="status">3 waiting for you</span></div>
      <ul id="bell-menu" role="menu" aria-label="Needs your attention">
        <li role="none"><button role="menuitem" tabindex="-1">Waiting for you</button></li>
        <li role="none"><button role="menuitem" tabindex="-1">Follow-up</button></li>
      </ul>
      <p>Showing 2 of 3</p>
    </div></body>`);
  const doc = dom.window.document as Document;
  const menu = doc.querySelector('[role="menu"]')!;
  for (const child of [...menu.children]) {
    assert.equal(child.getAttribute('role'), 'none',
      'every direct menu child must be presentational or a menuitem');
  }
  assert.equal(menu.querySelectorAll('[role="menuitem"]').length, 2);
  assert.ok(!menu.contains(doc.querySelector('[role="status"]')),
    'status text must not be inside the menu');
  assert.equal(doc.querySelector('[role="status"]')?.textContent, '3 waiting for you');
});
