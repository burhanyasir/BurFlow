// Team 4 2026-12-25 16:32 PKT — dashboard chrome focus-visible audit
// (14:32 future plan item 3, first half). Button-by-button audit of
// dash/shell.tsx: the elements named there (mobile search toggle,
// bell, More-sheet close, bottom nav) carry no ring class, but they
// are NOT unindicated — dashboard.css has one global unlayered
// `:focus-visible { outline: 2px solid var(--ring); outline-offset:
// 2px }`, and the strong-focus preference raises it to 3px/2px
// (5px total reach). The real gap in the same class is clipping:
// that outline is cut off where chrome containers leave less than
// its reach around a full-bleed focusable.
//   1. Bell menuitems are full-width (px-4, no container padding)
//      inside an overflow-hidden popup + overflow-y-auto list, so
//      the outline's left/right segments are clipped away; only
//      top/bottom slivers show.
//   2. The More-sheet scroll region has no top padding and its
//      first group has no heading, so the first link sits flush
//      with the scrollport top and its top outline is clipped.
//   3. The mobile bottom nav has px-1 (4px): the normal outline
//      (2+2) lands exactly flush with the viewport edge and the
//      strong-focus outline (3+2=5px) is clipped 1px on the
//      first/last items.
// Fix: give each container at least the strong-focus reach (6px):
// bell list px-1.5/py-1.5 with rounded menuitems, More-sheet scroll
// region pt-1.5, bottom nav px-1.5. No element gains a redundant
// ring class — the global outline stays the single indicator.
// Source-wiring evidence only — no real browser/SR claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const shell = readFileSync(join(here, '..', 'src/components/dash/shell.tsx'), 'utf8');
const dashCss = readFileSync(join(here, '..', 'src/styles/dashboard.css'), 'utf8');

/** JSX opening-tag chunk starting at the first occurrence of `marker`. */
function tagFrom(marker: string, len = 900): string {
  const i = shell.indexOf(marker);
  assert.notEqual(i, -1, `marker present: ${marker}`);
  return shell.slice(i, i + len);
}

test('guard: one global focus outline covers ring-less chrome triggers', () => {
  assert.match(dashCss, /:focus-visible\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*)?outline: 2px solid var\(--ring\);\s*outline-offset: 2px;/,
    'global :focus-visible outline (2px + 2px offset) present');
  // The ring-less triggers must not remove that outline.
  for (const marker of [
    'ref={triggerRef}',            // bell trigger
    'ref={mobileSearchToggleRef}', // mobile search toggle
    'aria-label="Close menu"',     // More-sheet close
    'aria-haspopup="dialog"',      // bottom-nav More
  ]) {
    assert.doesNotMatch(tagFrom(marker, 700), /outline-none/,
      `${marker} keeps the global focus outline`);
  }
});

test('bell menu list leaves room for the focus outline (was full-bleed in overflow-hidden popup)', () => {
  const list = tagFrom('<ul id={menuId}', 300);
  assert.match(list, /overflow-y-auto px-1\.5 py-1\.5/,
    'menu list pads 6px on every side (>= strong-focus 5px reach)');
  const item = tagFrom('data-menu-focus-id={item.id}', 400);
  assert.match(item, /rounded-lg/, 'menuitem hover/focus surface is an inset pill, not full-bleed');
  assert.match(item, /focus:bg-surface-2/, 'menuitem focus background kept');
});

test('More-sheet scroll region leaves top room for the first link outline', () => {
  const region = tagFrom('max-h-[65dvh] overflow-y-auto', 200);
  assert.match(region, /overflow-y-auto pt-1\.5 pb-2/,
    'scroll region pads 6px at top (first group has no heading, link was flush)');
});

test('mobile bottom nav leaves edge room for the strong-focus outline', () => {
  const nav = tagFrom('sticky bottom-0 z-30 grid grid-cols-5', 300);
  assert.match(nav, /px-1\.5/, 'bottom nav pads 6px at the edges (was px-1 = 4px, strong-focus needs 5px)');
  assert.doesNotMatch(nav, /\bpx-1\b(?!\\?\.)/, 'old 4px edge padding gone');
});
