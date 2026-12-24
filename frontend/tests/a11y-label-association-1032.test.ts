// Team4 2026-12-24 10:32 PKT — visible-label association class.
// Audit (base c585fd7d = PR #214 content): several live surfaces render a
// visible <label> next to a control but never associate it (no htmlFor/id,
// no wrapping, no aria-label), so the control's accessible name falls back
// to placeholder/value or nothing (WCAG 1.3.1 info & relationships,
// 3.3.2 labels or instructions, 4.1.2 name/role/value):
//  - /demo form (public conversion surface): 7 fields; ui/Input|Select|
//    Textarea already support a `label` prop that wires htmlFor/id, but
//    DemoPage rendered its own unassociated <label> instead.
//  - Dashboard knowledge modals: KbGapConvertModal (2), WebsiteScannerModal
//    (3) — raw input/select/textarea beside unassociated labels.
//  - /tools/roi-calculator: 9 range sliders beside unassociated labels
//    (the support-rate slider shares one label with time-saving and had
//    no name of its own at all).
// Fix: associate every one (label prop / htmlFor+id / aria-label for the
// second slider under a shared label). Wiring evidence only — no real
// screen-reader claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

// No <label> without htmlFor that does not wrap a control, in the audited
// live files. (SliderField tools pages keep a decorative label but their
// input carries aria-label — not in this list.)
const AUDITED = [
  'src/pages/demo/DemoPage.tsx',
  'src/components/dashboard/knowledge/KbGapConvertModal.tsx',
  'src/components/dashboard/knowledge/WebsiteScannerModal.tsx',
  'src/pages/tools/ROICalculator.tsx',
];

for (const file of AUDITED) {
  test(`${file}: every visible label is associated with its control`, () => {
    const src = read(file);
    const unassociated: string[] = [];
    for (const m of src.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/g)) {
      if (m[1].includes('htmlFor')) continue;
      if (/<(input|select|textarea)\b/.test(m[2])) continue;
      unassociated.push(m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60));
    }
    assert.deepEqual(unassociated, [], `unassociated labels: ${unassociated.join(' | ')}`);
  });
}

test('DemoPage fields use the ui label prop (htmlFor/id wiring in ui components)', () => {
  const src = read('src/pages/demo/DemoPage.tsx');
  for (const label of ['Full name *', 'Work email *', 'Company *', 'Team size', 'Preferred date *', 'Preferred time', 'What would you like to focus on?']) {
    assert.ok(src.includes(`label="${label}"`), `missing label prop: ${label}`);
  }
});

test('knowledge modals: htmlFor/id pairs present', () => {
  const kb = read('src/components/dashboard/knowledge/KbGapConvertModal.tsx');
  for (const id of ['kb-gap-question', 'kb-gap-answer']) {
    assert.ok(kb.includes(`htmlFor="${id}"`) && kb.includes(`id="${id}"`), `missing pair ${id}`);
  }
  const scan = read('src/components/dashboard/knowledge/WebsiteScannerModal.tsx');
  for (const id of ['scan-website-url', 'scan-crawl-depth', 'scan-mode']) {
    assert.ok(scan.includes(`htmlFor="${id}"`) && scan.includes(`id="${id}"`), `missing pair ${id}`);
  }
});

test('ROI sliders: every range input has an accessible name', () => {
  const src = read('src/pages/tools/ROICalculator.tsx');
  const ranges = [...src.matchAll(/<input[^>]*type="range"[\s\S]*?\/>/g)].map(m => m[0]);
  assert.equal(ranges.length, 9);
  for (const r of ranges) {
    assert.ok(/\bid="roi-[^"]+"/.test(r) || /aria-label="[^"]+"/.test(r), `unnamed slider: ${r.slice(0, 120)}`);
  }
  // The support-rate slider sits under the shared "Support time saved"
  // label, so it needs its own aria-label.
  assert.ok(src.includes('aria-label="Support rate per hour"'));
});
