// Team 4 2026-12-25 18:32 PKT — mobile bottom-nav DOM order
// (16:32 future plan item 3, second half). Measured tradeoff:
// the bottom nav sat AFTER <main> in the DOM, so a mobile keyboard /
// switch user had to tab through every focusable in the page content
// before reaching primary navigation (the skip link only bypasses TO
// main, never to nav). Moving the nav before <main> in DOM makes
// focus order header -> nav -> main, the same logical order desktop
// sidebar already has; the visual bottom placement is kept with flex
// `order-last` inside the content column (sticky bottom-0 unchanged),
// so no visual redesign. Desktop is unaffected: the nav is md:hidden
// (display:none, unfocusable) and the sidebar nav stays first.
// Source-wiring evidence only — no real browser/SR claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const shell = readFileSync(join(here, '..', 'src/components/dash/shell.tsx'), 'utf8');

const bottomNavAt = shell.indexOf('sticky bottom-0 z-30 grid grid-cols-5');
const mainAt = shell.indexOf('id="main-content"');
const headerAt = shell.indexOf('<header className="sticky top-0');

test('mobile bottom nav precedes main in DOM (primary nav reachable without tabbing through page content)', () => {
  assert.notEqual(bottomNavAt, -1, 'bottom nav present');
  assert.notEqual(mainAt, -1, 'main present');
  assert.ok(bottomNavAt < mainAt,
    `bottom nav (at ${bottomNavAt}) must come before main (at ${mainAt}) in DOM/focus order`);
});

test('bottom nav stays visually last + sticky via flex order, desktop-hidden', () => {
  const navTag = shell.slice(shell.lastIndexOf('<nav', bottomNavAt), bottomNavAt + 300);
  assert.match(navTag, /\border-last\b/, 'order-last keeps visual bottom placement in the flex column');
  assert.match(navTag, /sticky bottom-0/, 'sticky bottom placement kept');
  assert.match(navTag, /md:hidden/, 'still mobile-only (desktop sidebar nav unaffected)');
  assert.match(navTag, /px-1\.5/, 'fe1632 strong-focus edge padding kept');
});

test('guard: header still first in content column, skip link + main target intact', () => {
  assert.ok(headerAt !== -1 && headerAt < bottomNavAt, 'header precedes bottom nav in DOM');
  assert.match(shell, /<a href="#main-content" className="skip-link">Skip to main content<\/a>/,
    'skip link kept (main still one keystroke away)');
  assert.match(shell, /<main\s*\n\s*id="main-content"\s*\n\s*tabIndex=\{-1\}/,
    'main skip target kept');
});

test('guard: More sheet dialog + its trigger wiring unchanged by the move', () => {
  assert.match(shell, /role="dialog"\s*\n\s*aria-modal="true"\s*\n\s*aria-label="All dashboard sections"/,
    'More sheet dialog kept');
  assert.match(shell, /aria-haspopup="dialog"[\s\S]{0,200}aria-controls=\{moreOpen \? moreSheetId : undefined\}/,
    'More trigger controls wiring kept');
});
