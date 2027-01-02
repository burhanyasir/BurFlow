import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// WCAG 2.5.8 (AA): pointer targets at least 24x24 CSS px. Checkbox/radio
// inputs render 16-20px; the clickable target is the wrapping <label>
// (clicking it toggles the control), so every label that wraps a
// checkbox/radio must itself be at least 24px tall (min-h-6+), and a
// bare checkbox with no wrapping label has only its own 16px box.
// Shared Checkbox/Radio can render without a text label, so their label
// also needs min-w-6. The Switch knob uses a physical translate-x; in
// RTL (ar/ur shipped) it must translate the other way or it overflows
// the track.

const SRC = new URL('../src', import.meta.url).pathname;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx$/.test(name)) out.push(p);
  }
  return out;
}

function minHeightPx(cls: string): number {
  let px = 0;
  for (const raw of cls.split(/\s+/)) {
    const t = raw.split(':').pop() ?? '';
    const m = t.match(/^(?:min-h|h)-(\d+(?:\.\d+)?)$/);
    if (m) px = Math.max(px, Number(m[1]) * 4);
    const py = t.match(/^py-(\d+(?:\.\d+)?)$/);
    if (py) px = Math.max(px, Number(py[1]) * 8 + 16);
  }
  return px;
}

test('every checkbox/radio is wrapped in a label at least 24px tall', () => {
  const offenders: string[] = [];
  let seen = 0;
  for (const file of walk(SRC)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/type="(?:checkbox|radio)"/g)) {
      seen++;
      const before = src.slice(Math.max(0, m.index - 600), m.index);
      const labelIdx = before.lastIndexOf('<label');
      const closeIdx = before.lastIndexOf('</label>');
      if (labelIdx === -1 || labelIdx < closeIdx) {
        offenders.push(`${relative(SRC, file)}: bare ${m[0]} with no wrapping label (16px target)`);
        continue;
      }
      const labelTag = before.slice(labelIdx);
      const cls = labelTag.match(/className="([^"]*)"/)?.[1] ?? '';
      if (minHeightPx(cls) < 24) {
        offenders.push(`${relative(SRC, file)}: label "${cls}" under 24px tall`);
      }
    }
  }
  // Floor lowered 7→6 in design/crm-jan1: the LeadInbox overdue
  // checkbox became the design's Follow-up select, not a bare input.
  assert.ok(seen >= 6, `expected to scan checkbox/radio inputs, saw ${seen}`);
  assert.deepEqual(offenders, []);
});

test('shared Checkbox/Radio label is at least 24x24 even without text', () => {
  for (const name of ['Checkbox.tsx', 'Radio.tsx']) {
    const src = readFileSync(join(SRC, 'components/ui', name), 'utf8');
    const cls = src.match(/<label[^>]*className="([^"]*)"/)?.[1] ?? '';
    assert.match(cls, /\bmin-h-6\b/, `${name} label needs min-h-6: ${cls}`);
    assert.match(cls, /\bmin-w-6\b/, `${name} label needs min-w-6: ${cls}`);
  }
});

test('Switch label target is 24px and knob mirrors in RTL', () => {
  const src = readFileSync(join(SRC, 'components/ui/Switch.tsx'), 'utf8');
  assert.match(src, /min-h-6/, 'Switch outer/label needs min-h-6');
  assert.match(src, /rtl:-translate-x-5/, 'Switch knob must mirror under dir=rtl');
});
