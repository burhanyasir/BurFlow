import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// Team4 2026-12-24 22:32 PKT — fake-tab defect class.
// Six live surfaces (Tools filter, AI prompt generator, prompt optimizer,
// email signature format, sitemap split/merge, Knowledge document filter)
// marked plain toggle/filter buttons up as role="tablist"/role="tab" with
// aria-selected, but none had a tabpanel, aria-controls, roving tabindex or
// arrow-key handling. A screen reader announces "tab, selected" and the
// user expects a panel plus Left/Right/Home/End navigation that does not
// exist; keyboard focus also stops on every "tab" instead of one.
// Toggle/filter groups must be role="group" + aria-pressed (the pattern
// ConversationDashboard filters already use). Real tabs (Settings,
// ui/Tabs) must carry the full pattern: tabpanel + aria-controls +
// arrow-key handling.

const SRC = new URL('../src', import.meta.url).pathname;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx$/.test(name)) out.push(p);
  }
  return out;
}

test('every role="tab" surface is a real tab pattern (panel + controls + arrow keys)', () => {
  const offenders: string[] = [];
  for (const file of walk(SRC)) {
    const src = readFileSync(file, 'utf8');
    if (!src.includes('role="tab"')) continue;
    const missing: string[] = [];
    if (!src.includes('role="tabpanel"')) missing.push('no tabpanel');
    if (!src.includes('aria-controls')) missing.push('no aria-controls');
    if (!/onKeyDown|ArrowRight|ArrowLeft/.test(src)) missing.push('no arrow-key handling');
    if (missing.length) offenders.push(`${relative(SRC, file)}: ${missing.join(', ')}`);
  }
  assert.deepEqual(offenders, [], `fake tabs:\n${offenders.join('\n')}`);
});

test('former fake-tab toggle groups expose pressed state instead', () => {
  const groups = [
    'pages/tools/ToolsPage.tsx',
    'pages/tools/AiPromptGeneratorPage.tsx',
    'pages/tools/PromptOptimizerPage.tsx',
    'pages/tools/EmailSignatureGeneratorPage.tsx',
    'pages/tools/SitemapSplitMergerPage.tsx',
    'pages/admin/knowledge/KnowledgeDashboard.tsx',
  ];
  for (const rel of groups) {
    const src = readFileSync(join(SRC, rel), 'utf8');
    assert.ok(!src.includes('role="tablist"'), `${rel} still claims tablist`);
    assert.ok(!src.includes('aria-selected'), `${rel} still uses aria-selected`);
    assert.ok(src.includes('role="group"'), `${rel} missing role="group"`);
    assert.ok(src.includes('aria-pressed'), `${rel} missing aria-pressed`);
  }
});
