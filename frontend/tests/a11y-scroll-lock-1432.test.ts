// Team4 2026-12-23 14:32 PKT — body scroll-lock refcount.
// Six surfaces locked body scroll ad-hoc: Modal/Drawer set overflow=''
// on close/unmount (clobbering any pre-existing value AND unlocking
// while another dialog is still open); LeadCaptureModal/ExitIntentPopup/
// dash More-sheet saved+restored prevOverflow, which breaks nested:
// A saves '', B saves 'hidden'; A closes first -> restores '' (page
// scrolls behind still-open B), B closes -> restores 'hidden' (page
// stuck unscrollable forever). Fix: one refcounted core — first lock
// saves+sets, last release restores, releases idempotent/out-of-order
// safe; all six surfaces wire through it, none touches body overflow
// directly. Source + core evidence only — no SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const corePath = join(here, '..', 'src/hooks/scrollLockCore.ts');
const core: any = existsSync(corePath) ? await import(corePath) : {};

const fakeBody = (overflow = '') => ({ style: { overflow } });

test('nested locks: closing first-opened does not unlock, last close restores (no stuck hidden)', () => {
  assert.equal(typeof core.createBodyScrollLock, 'function', 'core must exist (pre-fix: none)');
  const body = fakeBody('');
  const lock = core.createBodyScrollLock(body);
  const releaseA = lock.acquire();
  const releaseB = lock.acquire();
  assert.equal(body.style.overflow, 'hidden');
  releaseA(); // A closes while B still open
  assert.equal(body.style.overflow, 'hidden', 'still locked while B open');
  releaseB();
  assert.equal(body.style.overflow, '', 'restored after last release, not stuck hidden');
});

test('pre-existing overflow preserved; double/out-of-order release safe', () => {
  const body = fakeBody('auto');
  const lock = core.createBodyScrollLock(body);
  const r1 = lock.acquire();
  const r2 = lock.acquire();
  r2(); r2(); // double release must not unlock early or go negative
  assert.equal(body.style.overflow, 'hidden');
  r1(); r1();
  assert.equal(body.style.overflow, 'auto', 'original value restored, not clobbered to empty');
  const r3 = lock.acquire(); // reusable after full release
  assert.equal(body.style.overflow, 'hidden');
  r3();
  assert.equal(body.style.overflow, 'auto');
});

test('all six surfaces wire through the shared lock; no direct body overflow writes elsewhere', () => {
  const surfaces = [
    'src/components/ui/Modal.tsx',
    'src/components/ui/Drawer.tsx',
    'src/components/LeadCaptureModal.tsx',
    'src/components/landing/ExitIntentPopup.tsx',
    'src/components/dash/shell.tsx',
  ];
  for (const s of surfaces) {
    const src = read(s);
    assert.match(src, /useBodyScrollLock|lockBodyScroll/, `${s} must use shared scroll lock`);
    assert.doesNotMatch(src, /document\.body\.style\.overflow\s*=/, `${s} must not write body overflow directly`);
  }
  // Sweep: no other file under src writes body overflow directly.
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name) && !p.endsWith('scrollLockCore.ts')) {
        if (/document\.body\.style\.overflow\s*=/.test(readFileSync(p, 'utf8'))) offenders.push(p);
      }
    }
  };
  walk(join(here, '..', 'src'));
  assert.deepEqual(offenders, [], `direct body-overflow writers remain: ${offenders.join(', ')}`);
});
