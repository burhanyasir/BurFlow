import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// WCAG 2.5.8 (AA): pointer targets at least 24x24 CSS px, unless the
// target is inline in a sentence, spacing-equivalent, essential, or
// user-agent controlled. The 1432 slice fixed icon buttons; this slice
// covers the residual standalone text-only buttons/links (Retry,
// View all, Clear all, Refresh, Back to home, stacked contact links),
// none of which sits inside a sentence, so the inline exception does
// not apply. Height is estimated from the literal Tailwind classes:
// explicit h-/min-h-/size-, else line-height + vertical padding.

const SRC = new URL('../src', import.meta.url).pathname;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx$/.test(name)) out.push(p);
  }
  return out;
}

const sp = (v: string) => Number(v) * 4; // Tailwind spacing unit = 4px

function estimatedHeight(cls: string): number {
  let h: number | null = null;
  let minH: number | null = null;
  let py: number | null = null;
  let p: number | null = null;
  let text = 16;
  let lh: number | null = null;
  for (const raw of cls.replace(/\$\{[^}]*\}/g, ' ').split(/\s+/)) {
    const t = raw.split(':').pop() ?? '';
    let m: RegExpMatchArray | null;
    if ((m = t.match(/^h-(\d+(?:\.\d+)?)$/))) h = sp(m[1]);
    else if ((m = t.match(/^min-h-(\d+(?:\.\d+)?)$/))) minH = sp(m[1]);
    else if ((m = t.match(/^size-(\d+(?:\.\d+)?)$/))) { h = sp(m[1]); minH = sp(m[1]); }
    else if ((m = t.match(/^py-(\d+(?:\.\d+)?)$/))) py = sp(m[1]);
    else if ((m = t.match(/^p-(\d+(?:\.\d+)?)$/))) p = sp(m[1]);
    else if (t === 'text-xs') { text = 12; lh = 16; }
    else if (t === 'text-sm') { text = 14; lh = 20; }
    else if (t === 'text-base') { text = 16; lh = 24; }
    else if ((m = t.match(/^text-\[(\d+)px\]$/))) { text = Number(m[1]); lh = text * 1.4; }
    else if ((m = t.match(/^leading-(\d+(?:\.\d+)?)$/))) lh = sp(m[1]);
    else if (t === 'leading-none') lh = text;
  }
  if (lh === null) lh = text * 1.5;
  const pad = py ?? p ?? 0;
  let est = h ?? lh + 2 * pad;
  if (minH !== null) est = Math.max(est, minH);
  return est;
}

test('standalone button/link targets estimate at least 24px tall (WCAG 2.5.8)', () => {
  const offenders: string[] = [];
  for (const file of walk(SRC)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/<(button|a)\b([^>]*?)(?:>|\/>)/gs)) {
      const cm = m[2].match(/className=(?:"([^"]*)"|\{`([^`]*)`\}|\{"([^"]*)"\})/s);
      if (!cm) continue;
      const cls = cm[1] ?? cm[2] ?? cm[3] ?? '';
      const est = estimatedHeight(cls);
      if (est < 24) {
        const line = src.slice(0, m.index).split('\n').length;
        offenders.push(`${relative(SRC, file)}:${line} <${m[1]}> ~${est.toFixed(0)}px "${cls.trim().slice(0, 100)}"`);
      }
    }
  }
  assert.deepEqual(offenders, [], `targets under 24px:\n${offenders.join('\n')}`);
});
