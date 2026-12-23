// Team4 2026-12-23 10:32 PKT — Modal/Drawer accessible name/description.
// Both dialogs are live dashboard surfaces (KbGapConvertModal,
// WebsiteScannerModal pass title+description), but role="dialog" carried
// aria-label={title} duplicating the visible <h2> (SR hears the title
// twice / heading not the name source), the description <p> was never
// linked via aria-describedby (not announced on open), a whitespace-only
// title still became the name, the Close button label never said WHICH
// dialog, its svg was exposed, it had no focus-visible ring, and the
// spring/scale/slide motion ignored prefers-reduced-motion. Drawer had
// no description prop at all. Fix: aria-labelledby -> h2 id,
// aria-describedby -> description id (only when present), fallback
// aria-label only with no usable title, close label names the dialog,
// icon aria-hidden, focus-visible ring, reduced motion = opacity only.
// Pure decisions in dialogCore (same split as toastCore); wiring asserts
// Modal.tsx/Drawer.tsx mount them. Source evidence only — no SR claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const modal = read('src/components/ui/Modal.tsx');
const drawer = read('src/components/ui/Drawer.tsx');
const corePath = join(here, '..', 'src/hooks/dialogCore.ts');
const core: any = existsSync(corePath) ? await import(corePath) : {};

test('name: title labels via h2 id, never duplicated aria-label', () => {
  assert.equal(typeof core.dialogNameAttrs, 'function', 'core must decide name attrs (pre-fix: none)');
  const a = core.dialogNameAttrs('Scan a Website', 'Crawl your site', 't1', 'd1');
  assert.equal(a['aria-labelledby'], 't1');
  assert.equal(a['aria-describedby'], 'd1');
  assert.equal(a['aria-label'], undefined, 'aria-label would duplicate the h2');
});

test('name: no/blank title falls back to aria-label, no dangling ids', () => {
  for (const t of [undefined, '', '   ']) {
    const a = core.dialogNameAttrs(t, undefined, 't1', 'd1');
    assert.equal(a['aria-label'], 'Dialog');
    assert.equal(a['aria-labelledby'], undefined);
    assert.equal(a['aria-describedby'], undefined, 'no description -> no describedby');
  }
  const b = core.dialogNameAttrs('  Scan  ', '   ', 't1', 'd1');
  assert.equal(b['aria-labelledby'], 't1', 'padded real title still labels');
  assert.equal(b['aria-describedby'], undefined, 'blank description not linked');
});

test('close label names which dialog it closes', () => {
  assert.equal(typeof core.dialogCloseLabel, 'function');
  assert.match(core.dialogCloseLabel('modal', 'Scan a Website'), /Scan a Website/);
  assert.match(core.dialogCloseLabel('drawer', 'Filters'), /Filters/);
  assert.equal(core.dialogCloseLabel('modal', undefined), 'Close modal');
  assert.equal(core.dialogCloseLabel('drawer', '  '), 'Close drawer');
});

test('wiring: Modal + Drawer use core, ids on h2/p, icon hidden, ring, reduced motion', () => {
  for (const [name, src] of [['Modal', modal], ['Drawer', drawer]] as const) {
    assert.match(src, /dialogNameAttrs/, `${name} must use dialogCore`);
    assert.match(src, /useId/, `${name} needs stable ids`);
    assert.match(src, /<h2 id=\{titleId\}/, `${name} h2 carries titleId`);
    assert.doesNotMatch(src, /aria-label=\{title/, `${name} must not duplicate title in aria-label`);
    assert.match(src, /aria-hidden="true"[^>]*focusable="false"|focusable="false"[^>]*aria-hidden="true"/, `${name} close icon hidden from AT`);
    assert.match(src, /focus-visible:/, `${name} close button needs focus-visible ring`);
    assert.match(src, /useReducedMotion/, `${name} must respect prefers-reduced-motion`);
    assert.match(src, /dialogCloseLabel/, `${name} close label from core`);
  }
  assert.match(modal, /<p id=\{descriptionId\}/, 'Modal description p carries descriptionId');
  assert.match(drawer, /description\?: string/, 'Drawer gains optional description prop');
  assert.match(drawer, /<p id=\{descriptionId\}/, 'Drawer description p carries descriptionId');
});
