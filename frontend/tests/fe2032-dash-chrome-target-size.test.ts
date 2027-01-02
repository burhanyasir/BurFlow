// Team 4 2026-12-25 20:32 PKT — dashboard chrome target-size audit
// (18:32 future plan item 3: header/sidebar size-9 targets).
// Measured against the chrome's own established pattern: mobile
// search toggle, bell, More-sheet close/links already use 44px
// (size-11 / min-h-[44px] / 48-56px rows), but the same chrome had
// drifted below it — mobile log-out size-9 (36), mobile clear-search
// size-8 (32), desktop clear-search size-7 (28), bell sm:size-10
// (40), sidebar collapse/help/log-out size-9 (36), collapsed logo
// link 36, expanded/mobile logo links 32 (size-8 mark), nav/More
// rows ~40 (py-2.5 + text-sm), desktop search input h-10 (40),
// bell Retry min-h-6 (24). Two sidebar text links were below even
// WCAG 2.2 AA 2.5.8 (24x24): Help & guides / Contact us and the
// billing link are standalone text-xs links ~16px tall (not inline
// in a sentence, so the inline exception does not apply) — while
// the same Help/Contact links in the mobile More sheet already
// carry min-h-[44px]. Fix: chrome targets to 44px (clear-search
// buttons 36/40, bounded by their 44px input), no visual redesign.
// Source-wiring evidence only — no real browser/touch claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const shell = readFileSync(join(here, '..', 'src/components/dash/shell.tsx'), 'utf8');

test('mobile header targets match the 44px pattern (log-out was the 36px outlier)', () => {
  // Guards: the pattern that already existed.
  assert.match(shell, /aria-label="Search chats"[\s\S]{0,300}grid size-11/,
    'mobile search toggle stays 44px');
  assert.match(shell, /grid size-11 place-items-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground"/,
    'bell is 44px at every width (no sm:size-10 shrink)');
  assert.doesNotMatch(shell, /sm:size-10/, 'bell no longer shrinks to 40px on sm+');
  assert.match(shell, /aria-label="Log out"\s*\n\s*onClick=\{logout\}\s*\n\s*className="grid size-11[^"]*md:hidden"/,
    'mobile log-out is 44px like its header neighbours');
});

test('clear-search buttons are as large as their 44px input allows', () => {
  assert.match(shell, /h-11 w-full rounded-full border border-hairline bg-surface pl-9 pr-11 text-sm/,
    'desktop search input is 44px tall (was h-10)');
  assert.match(shell, /absolute right-0\.5 top-1\/2 grid size-9 -translate-y-1\/2/,
    'desktop clear-search is 36px inside the 44px input (was size-7/28)');
  assert.match(shell, /absolute right-0\.5 top-1\/2 grid size-10 -translate-y-1\/2/,
    'mobile clear-search is 40px inside the 44px input (was size-8/32)');
});

test('sidebar icon targets and logo links are 44px', () => {
  assert.doesNotMatch(shell, /grid size-9 (shrink-0 )?place-items-center rounded-(lg|full)/,
    'no 36px icon-button targets left in the chrome');
  assert.match(shell, /grid size-11 shrink-0 place-items-center rounded-lg border border-white\/20/,
    'collapse toggle is 44px');
  assert.match(shell, /collapsed \? 'absolute -right-\[22px\] top-4/,
    'collapsed collapse toggle keeps half-overlap at 44px (was -right-[18px] for 36px)');
  assert.match(shell, /className="mb-2 grid size-11 place-items-center rounded-lg/,
    'collapsed help link is 44px');
  assert.match(shell, /aria-label="Log out"\s*\n\s*title="Log out"[\s\S]{0,160}grid size-11 shrink-0/,
    'sidebar log-out is 44px');
  assert.match(shell, /to="\/dashboard" className="mx-auto grid size-11 place-items-center"/,
    'collapsed logo link target is 44px (mark itself stays size-9)');
  assert.equal((shell.match(/className="inline-flex min-h-11 items-center" aria-label="BurFlow home/g) || []).length, 2,
    'expanded sidebar + mobile header logo links are 44px tall');
});

test('nav rows and standalone text links meet 44px (text links were ~16px, under AA 24px)', () => {
  assert.match(shell, /relative flex min-h-11 items-center gap-3 rounded-xl px-3 py-2\.5/,
    'sidebar nav links are at least 44px tall (was ~40)');
  assert.match(shell, /relative flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2\.5/,
    'More disclosure row is at least 44px tall (was ~40)');
  assert.match(shell, /to="\/docs" className="inline-flex min-h-11 items-center gap-1\.5/,
    'sidebar Help & guides is 44px, matching the More-sheet copy');
  assert.match(shell, /to="\/contact" className="inline-flex min-h-11 items-center /,
    'sidebar Contact us is 44px, matching the More-sheet copy');
  assert.match(shell, /className="mt-1 inline-flex min-h-11 items-center text-xs font-semibold text-\[var\(--dash-lime\)\]/,
    'billing link is 44px (was ~16px standalone text link)');
  assert.match(shell, /role="menuitem" tabIndex=\{-1\} onClick=\{load\} className="[^"]*min-h-11 min-w-11/,
    'bell Retry is 44px (was min-h-6/24)');
});

test('guard: already-44px+ mobile surfaces unchanged', () => {
  assert.match(shell, /min-h-\[56px\]/, 'bottom nav rows stay 56px');
  assert.match(shell, /min-h-\[48px\]/, 'More sheet rows stay 48px');
  assert.match(shell, /aria-label="Close menu"[\s\S]{0,200}grid size-11 place-items-center rounded-full/,
    'More sheet close stays 44px');
  assert.match(shell, /order-last sticky bottom-0/, 'fe1832 bottom-nav DOM/visual order kept');
  assert.match(shell, /px-1\.5 pb-\[env\(safe-area-inset-bottom\)\]/, 'fe1632 focus-clip padding kept');
});
