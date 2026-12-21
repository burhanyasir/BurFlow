import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src', import.meta.url).pathname;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|css)$/.test(name)) out.push(p);
  }
  return out;
}

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrast = (a: string, b: string) =>
  (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

test('placeholder text token meets WCAG AA 4.5:1 on light input bg', () => {
  const theme = readFileSync(join(SRC, 'theme/theme.css'), 'utf8');
  const token = (n: string) => theme.match(new RegExp(`--color-neutral-${n}:\\s*(#[0-9A-Fa-f]{6})`))![1];
  // neutral-300 (#B0B0B9) is ~2.15:1 — must not be used for placeholder text.
  const offenders = walk(SRC).filter((f) =>
    readFileSync(f, 'utf8').includes('placeholder-[var(--color-neutral-300)]'));
  assert.deepEqual(offenders, [], `placeholder neutral-300 in: ${offenders.join(', ')}`);
  // Replacement neutral-500 on neutral-0 input background passes AA.
  assert.ok(contrast(token('500'), token('0')) >= 4.5,
    `neutral-500 contrast ${contrast(token('500'), token('0')).toFixed(2)} < 4.5`);
});
