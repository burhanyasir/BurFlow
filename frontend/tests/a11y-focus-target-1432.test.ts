import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src', import.meta.url).pathname;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

// OKLCH -> linear sRGB (Björn Ottosson matrices), then WCAG luminance.
function oklchLin(L: number, C: number, hDeg: number): number[] {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}
const lum = (rgb: number[]) =>
  0.2126 * Math.min(1, Math.max(0, rgb[0])) +
  0.7152 * Math.min(1, Math.max(0, rgb[1])) +
  0.0722 * Math.min(1, Math.max(0, rgb[2]));
const contrast = (fg: number[], bg: number[]) =>
  (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);

function token(block: string, name: string): number[] {
  const m = block.match(new RegExp(`--${name}:\\s*oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`));
  assert.ok(m, `token --${name} not found`);
  return oklchLin(Number(m[1]), Number(m[2]), Number(m[3]));
}

test('focus ring token meets WCAG 1.4.11 3:1 on dashboard surfaces, light and dark', () => {
  const css = readFileSync(join(SRC, 'styles/dashboard.css'), 'utf8');
  const [light, dark] = css.split('.dark {');
  for (const [label, block] of [['light', light], ['dark', dark]] as const) {
    const ring = token(block, 'ring');
    for (const bg of ['background', 'surface', 'surface-2']) {
      const ratio = contrast(ring, token(block, bg));
      assert.ok(ratio >= 3, `${label} ring on ${bg} is ${ratio.toFixed(2)}:1 (< 3:1)`);
    }
  }
  // The global keyboard outline must not dilute the ring with transparency:
  // at 75% over light surface-2 it measures ~3.9:1, but components that
  // remove it rely on their own ring, so the baseline stays full strength.
  assert.ok(!/:focus-visible\s*\{[^}]*color-mix\(in oklab, var\(--ring\) \d+%/.test(css),
    'global :focus-visible outline dilutes --ring with transparency');
});

test('no translucent focus ring classes (alpha-blended rings fall below 3:1 in light theme)', () => {
  // Measured (gamma-space composite over light surface): ring-primary/50
  // ~2.42:1, /40 ~1.98:1, /30 ~1.65:1, accent-600/30 ~1.35:1 — all < 3:1.
  const offenders: string[] = [];
  for (const f of walk(SRC)) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/focus(?:-visible)?:ring-[A-Za-z0-9_.\-[\]()]+?\/\d+/g)) {
      offenders.push(`${f.split('/src/')[1]}: ${m[0]}`);
    }
  }
  assert.deepEqual(offenders, [], `translucent focus rings:\n${offenders.join('\n')}`);
});

test('dashboard icon-only buttons meet WCAG 2.5.8 target size minimum 24x24', () => {
  const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');
  // Filter chip clear button was h-4 w-4 (16px).
  const filterBar = read('components/dashboard/DashboardFilterBar.tsx');
  assert.ok(!filterBar.includes('flex h-4 w-4 items-center justify-center rounded-full'),
    'filter clear button is 16px');
  assert.ok(filterBar.includes('size-6'), 'filter clear button is not 24px (size-6)');
  // Toast dismiss was a bare 16px icon with no padding.
  const toast = read('components/ui/Toast.tsx');
  assert.ok(toast.includes('size-6 shrink-0 place-items-center'),
    'toast dismiss button is not 24px (size-6)');
  // Alert dismiss was a bare 20px icon.
  const alert = read('components/ui/Alert.tsx');
  assert.ok(alert.includes('grid size-6'), 'alert dismiss button is not 24px (size-6)');
  // Owner panel toast dismiss was a bare 14px icon.
  // Exit-intent close was a bare 20px icon.
  assert.ok(read('components/landing/ExitIntentPopup.tsx').includes('grid size-6 place-items-center'),
    'exit-intent close button is not 24px (size-6)');
  const owner = read('pages/admin/owner/OwnerAdminPanel.tsx');
  assert.ok(owner.includes('grid size-11 shrink-0 place-items-center'),
    'owner toast dismiss button is not 44px (size-11)');
});
