// Run: node --test tests/public-surface-1153.test.ts   (from frontend/)
// Frontend/widget hunt 2026-12-21 11:53 PKT (reproduce-first):
// 1. StickyCta rendered on the homepage but carried a bare Tailwind
//    `hidden` class with no responsive restore, so the mobile sticky
//    CTA (tracked as location 'sticky_mobile') never showed at any
//    viewport — a dead CTA.
// 2. Public docs copy called BurFlow "your chatbot"; presentation
//    material must say AI sales agent, never chatbot, for BurFlow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');

test('sticky CTA is visible on mobile (no bare hidden class)', () => {
  const src = read('src/components/landing/sticky-cta.tsx');
  assert.ok(src.includes("location: 'sticky_mobile'"), 'sticky CTA tracking label missing');
  // A bare `hidden` token (not md:hidden / hidden md:...) hides it everywhere.
  const bareHidden = /(?:^|[\s"`])hidden(?:[\s"`$]|$)/m;
  assert.ok(!bareHidden.test(src), 'sticky CTA carries a bare `hidden` class — dead at every viewport');
  assert.ok(src.includes('md:hidden'), 'sticky CTA should be mobile-only via md:hidden');
});

test('public docs never call BurFlow a chatbot', () => {
  const src = read('src/pages/docs/KnowledgePage.tsx');
  assert.ok(!/your chatbot/i.test(src), 'KnowledgePage docs copy says "your chatbot"');
});
