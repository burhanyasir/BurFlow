// Team4 2026-12-28 12:32 PKT — bidi isolation residuals after
// fe0453 (path labels) + fe0553 (prose surfaces). Visitor/tenant
// prose still rendered raw inside LTR chrome on five surfaces:
// knowledge-gap visitor questions, knowledge-tester query/excerpt/
// chunk title (+ its question textarea), onboarding first-chat
// welcome + message bodies (+ its input), the tenant's own support
// subject list (owner-inbox counterpart was fixed in fe0553), and
// the signup mobile-card company line (desktop card already <bdi>).
// Arabic/Urdu runs there reorder around neutrals (numbers, "·",
// trailing punctuation) and truncate from the wrong end; RTL typing
// in the tester/onboarding inputs stays left-aligned. Fix pattern
// follows fe0553: block prose dir="auto", inline prose <bdi>,
// free-text inputs dir="auto". Source evidence only, no visual
// claim — VM visual at ship gate still owed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

test('knowledge gaps: visitor question block is dir=auto (truncate follows direction)', () => {
  // Knowledge page now count+links to /dashboard/unanswered; the
  // visitor-question list itself lives on UnansweredDashboard.
  const src = read('src/pages/admin/unanswered/UnansweredDashboard.tsx');
  assert.match(src, /<p dir="auto" className="break-words text-sm font-medium">\{q\.question\}<\/p>/, 'mobile question dir=auto');
  assert.match(src, /<p dir="auto" className="max-w-\[280px\] truncate text-sm" title=\{q\.question\}>\{q\.question\}<\/p>/, 'desktop truncated question dir=auto');
  assert.match(src, /<p dir="auto" className="mt-1\.5 text-xs italic text-muted-foreground">/, 'cluster question pattern dir=auto');
  assert.doesNotMatch(src, /<p className="(break-words|max-w-\[280px\] truncate)[^"]*">\{q\.question\}<\/p>/, 'raw visitor question remains');
});

test('knowledge tester: query + excerpt dir=auto, chunk title bdi, textarea dir=auto', () => {
  const src = read('src/components/dashboard/knowledge/KnowledgeTesterPanel.tsx');
  assert.match(src, /<p dir="auto" className="min-w-0 flex-1 text-sm font-medium">\{result\.query\}<\/p>/);
  assert.doesNotMatch(src, /<p className="min-w-0 flex-1 text-sm font-medium">\{result\.query\}<\/p>/, 'raw query remains');
  assert.match(src, /<p dir="auto" className="mt-1 line-clamp-3 text-xs text-muted-foreground">\{chunk\.excerpt\}<\/p>/);
  assert.doesNotMatch(src, /<p className="mt-1 line-clamp-3 text-xs text-muted-foreground">\{chunk\.excerpt\}<\/p>/, 'raw excerpt remains');
  assert.match(src, /<bdi>\{chunk\.title \|\| chunk\.sourceUrl \|\| 'Untitled source'\}<\/bdi>/, 'chunk title isolated before score neutral');
  assert.match(src, /<textarea\s+dir="auto"/, 'RTL test questions align by first strong character');
});

test('onboarding first chat: welcome + bodies dir=auto, input dir=auto', () => {
  const src = read('src/pages/admin/onboarding/steps/Step8FirstChat.tsx');
  assert.match(src, /<p dir="auto" className="text-sm text-muted-foreground mt-3">\{businessProfile \? businessProfile\.welcomeMessage/);
  assert.match(src, /<p dir="auto" className="text-sm">\{m\.content\}<\/p>/);
  assert.doesNotMatch(src, /<p className="text-sm">\{m\.content\}<\/p>/, 'raw chat body remains');
  assert.match(src, /id="step8-test-message"\s+dir="auto"/, 'RTL test message aligns by first strong character');
});

test('billing support list: tenant subject dir=auto (owner inbox already was)', () => {
  const src = read('src/pages/admin/billing/BillingDashboard.tsx');
  assert.match(src, /<p dir="auto" className="text-sm font-medium truncate">\{t\.subject\}<\/p>/);
  assert.doesNotMatch(src, /<p className="text-sm font-medium truncate">\{t\.subject\}<\/p>/, 'raw subject remains');
});

test('signup mobile card: company bdi like the desktop card, desktop unchanged', () => {
  const src = read('src/pages/admin/owner/SignupDashboard.tsx');
  assert.match(src, /\{item\.company && <p className="mt-2 text-sm text-foreground"><bdi>\{item\.company\}<\/bdi><\/p>\}/);
  assert.doesNotMatch(src, /\{item\.company && <p className="mt-2 text-sm text-foreground">\{item\.company\}<\/p>\}/, 'raw mobile company remains');
  assert.match(src, /\{item\.company && <span className="text-foreground"><bdi>\{item\.company\}<\/bdi><\/span>\}/, 'desktop company isolate kept');
});
