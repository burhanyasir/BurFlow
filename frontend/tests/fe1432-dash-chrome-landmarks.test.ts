// Team 4 2026-12-25 14:32 PKT — dashboard chrome landmarks/disclosures.
// 12:32 future plan slice: dashboard chrome a11y pass (focus
// order/landmarks), no locale/RTL change. Audit of dash/shell.tsx:
// the bell trigger already wires aria-controls to its menu (and only
// while the menu exists), but the other four disclosure triggers in
// the same chrome set aria-expanded with no aria-controls at all —
// sidebar collapse, desktop "More sections", mobile search toggle and
// mobile "More" (aria-haspopup=dialog) — so AT gets state with no
// relationship to the region being shown/hidden. The sidebar <aside>
// is also an unnamed complementary landmark (blank entry in landmark
// navigation), and the header route-title <p> carries a second
// aria-current="page" next to the active nav link's, so the current
// page is marked twice in the same viewport.
// Fix: useId ids + aria-controls on all four triggers (conditional
// where the controlled region unmounts when closed, same pattern as
// the bell, so the reference never dangles), a name for the sidebar
// complementary, and aria-current left only on the active nav link.
// Source-wiring evidence only — no real SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const shell = readFileSync(join(here, '..', 'src/components/dash/shell.tsx'), 'utf8');

/** JSX opening-tag chunk starting at the first occurrence of `marker`. */
function tagFrom(marker: string, len = 900): string {
  const i = shell.indexOf(marker);
  assert.notEqual(i, -1, `marker present: ${marker}`);
  return shell.slice(i, i + len);
}

test('sidebar complementary landmark is named and is the collapse target', () => {
  const aside = tagFrom('<aside', 500);
  assert.match(aside, /id=\{sidebarId\}/, 'aside carries the sidebar id');
  assert.match(aside, /aria-label="Dashboard sidebar"/,
    'complementary landmark has a name (was: blank in landmark list)');
  const collapse = tagFrom("aria-label={collapsed ? 'Expand sidebar'", 400);
  assert.match(collapse, /aria-controls=\{sidebarId\}/,
    'collapse/expand trigger controls the sidebar it collapses');
});

test('desktop More disclosure controls the expanded section', () => {
  const more = tagFrom('aria-expanded={moreExpanded}', 500);
  assert.match(more, /aria-controls=\{moreExpanded \? moreSectionId : undefined\}/,
    'More trigger controls its section, only while it is mounted');
  assert.match(shell, /id=\{moreSectionId\}/, 'expanded More items live in the controlled region');
});

test('mobile search toggle controls the search panel', () => {
  const toggle = tagFrom('ref={mobileSearchToggleRef}', 500);
  assert.match(toggle, /aria-controls=\{mobileSearchOpen \? mobileSearchId : undefined\}/,
    'search toggle controls the panel, only while it is mounted');
  assert.match(shell, /id=\{mobileSearchId\}/, 'mobile search panel carries the id');
});

test('mobile More button controls the sections dialog', () => {
  const more = tagFrom('aria-haspopup="dialog"', 400);
  assert.match(more, /aria-controls=\{moreOpen \? moreSheetId : undefined\}/,
    'More button controls the dialog, only while it is mounted');
  const dialog = tagFrom('ref={moreSheetRef}', 400);
  assert.match(dialog, /id=\{moreSheetId\}/, 'dialog carries the id');
});

test('current page is marked once: nav link only, not the header title', () => {
  assert.doesNotMatch(shell, /aria-current="page"/,
    'no hard-coded aria-current="page" (header title duplicated the nav link)');
  assert.match(shell, /aria-current=\{active \? 'page' : undefined\}/,
    'active nav link still carries aria-current');
});

test('guard: bell disclosure wiring and skip link stay intact', () => {
  assert.match(shell, /aria-controls=\{hasMenu \? menuId : undefined\}/,
    'bell keeps its conditional aria-controls');
  assert.match(shell, /<a href="#main-content" className="skip-link">/,
    'skip link still first chrome element');
  assert.match(shell, /<main\s*\n\s*id="main-content"/, 'main landmark keeps the skip target id');
});
