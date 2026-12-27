// Team FE 2026-12-27 11:53 PKT — remaining name-bearing joins
// (integrate-1053 next list). String-vs-JSX checked per surface:
// every site below is a plain-text string join except ChatDataTool's
// "Loaded: <file>" line, which is JSX text. An Arabic concern/CTA
// name, file name, business name or fetched URL pulled the fixed
// English frame into its RTL run and the title/message/label
// reordered. Fix is the fe0653/fe0832/fe0953/fe1032 pattern exactly:
// FSI (U+2068) … PDI (U+2069) around the name only in strings,
// <bdi> for the one JSX join, enums/numbers/frame outside,
// reassembled text identical apart from invisible marks, nothing
// new collected/displayed. Data fields (returned filename,
// snapshot businessName) and standalone name renders stay untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveBusinessIntelligenceSnapshot } from '../src/utils/business-profile.ts';
import { prepareKnowledgeUpload } from '../src/lib/knowledge-upload.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

const FSI = '\\\\u2068';
const PDI = '\\\\u2069';
const isolated = (head: string, expr: string, tail = '') =>
  new RegExp(head + FSI + '\\$\\{' + expr + '\\}' + PDI + tail);

test('analytics titles: concern + CTA names isolated inside the quotes', () => {
  const s = read('src/pages/admin/analytics/AnalyticsDashboard.tsx');
  assert.doesNotMatch(s, /`“\$\{concerns\[0\]\.name\}” comes up most`/);
  assert.doesNotMatch(s, /`People tap “\$\{ctaClicks\[0\]\.name\}” most`/);
  assert.match(s, isolated('`“', 'concerns\\[0\\]\\.name', '” comes up most`'));
  assert.match(s, isolated('`People tap “', 'ctaClicks\\[0\\]\\.name', '” most`'));
  // Stage title is a fixed enum label, not name-bearing.
  assert.doesNotMatch(s, /\\u2068\$\{plainStage/);
});

test('chat data tool: file name isolated in chat message, <bdi> in JSX line', () => {
  const s = read('src/components/tools/ChatDataTool.tsx');
  assert.doesNotMatch(s, /`Loaded \$\{file\.name\} —/);
  assert.match(s, isolated('`Loaded ', 'file\\.name', ' — '));
  assert.match(s, /Loaded: <span className="font-semibold"><bdi>\{fileName\}<\/bdi><\/span>/);
});

test('knowledge upload errors: file name isolated, returned filename untouched', async () => {
  const s = read('src/lib/knowledge-upload.ts');
  assert.doesNotMatch(s, /extracted from \$\{file\.name\}\./);
  assert.doesNotMatch(s, /`\$\\{file\.name\\} is empty/);
  assert.match(s, isolated('extracted from ', 'file\\.name', '\\. Nothing was uploaded'));
  assert.match(s, isolated('`', 'file\\.name', ' is empty —'));
  assert.match(s, /return \{ filename: file\.name,/);
  assert.doesNotMatch(s, /filename: `\\u2068/);
  await assert.rejects(
    () => prepareKnowledgeUpload(new File(['  \n'], 'empty.txt')),
    (err: Error) => err.message === '\u2068empty.txt\u2069 is empty — nothing was uploaded. Add some text and try again.',
  );
});

test('step3 knowledge: Uploading label isolated, standalone name untouched', () => {
  const s = read('src/pages/admin/onboarding/steps/Step3Knowledge.tsx');
  assert.doesNotMatch(s, /label=\{`Uploading \$\{f\.name\}`\}/);
  assert.match(s, isolated('label=\\{`Uploading ', 'f\\.name', '`\\}'));
  assert.match(s, /<p className="text-sm text-foreground truncate">\{f\.name\}<\/p>/);
});

test('business profile welcome: business name isolated, snapshot field untouched', () => {
  const snap = deriveBusinessIntelligenceSnapshot({ businessName: 'متجر النور', industry: 'Pet' });
  assert.ok(snap.welcomeMessage.startsWith('Welcome to \u2068متجر النور\u2069 👋'));
  assert.equal(snap.businessName, 'متجر النور');
});

test('ai chat with website: fetched URL (and its label head) isolated', () => {
  const s = read('src/pages/tools/AiChatWithWebsitePage.tsx');
  assert.doesNotMatch(s, /couldn't fetch \$\{url\.trim\(\)\} directly/);
  assert.match(s, isolated("couldn't fetch ", 'url\\.trim\\(\\)', ' directly —'));
  assert.match(s, isolated('`', 'label', ": I couldn't fetch "));
});
