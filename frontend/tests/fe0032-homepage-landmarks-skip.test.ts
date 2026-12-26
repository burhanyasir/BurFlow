// Team 4 2026-12-26 00:32 PKT — homepage bypass/landmarks.
// Audit (landing/demo/dashboard, PR #230 live 709ea4c): every public
// route except "/" renders inside PublicLayout (skip link first,
// SiteHeader banner, <main id="main-content" tabIndex={-1}>, SiteFooter
// contentinfo), and the dashboard shell has the same skip/landmark
// pattern (fe1432). The homepage is the one exception: App.tsx routes
// "/" straight to LandingPageV3, which renders <SiteHeader/> and
// <SiteFooter/> INSIDE its <main> and has no skip link at all — so
// keyboard visitors tab through the whole header nav (8 links + Log in
// + Start free + menu) before the scan form on every homepage visit
// (WCAG 2.4.1 Bypass Blocks), and landmark navigation reports the
// banner/contentinfo nested inside main instead of as top-level
// landmarks (1.3.1). Landing target sizes audited the same round pass
// the WCAG 2.2 AA 2.5.8 24px floor (nav/footer text links via the
// spacing exception, Start free/menu 36px, billing/scan 40px,
// ExitIntent close exactly 24px) — only the 44px pattern lags, so the
// missing bypass/landmarks on the highest-traffic page is the bigger
// real defect. Same chrome class: SiteHeader marks the active nav
// route with bold text only, no aria-current, on desktop and mobile.
// Fix: LandingPageV3 mirrors PublicLayout's structure (skip link,
// header, main#main-content, footer, sticky/widget/exit outside main)
// with the .landing/min-h-screen/bg classes kept on the wrapper so
// visuals do not change; SiteHeader nav links carry aria-current.
// Source-wiring evidence only — no real SR/device claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const landing = readFileSync(join(here, '..', 'src/pages/landing/LandingPageV3.tsx'), 'utf8');
const header = readFileSync(join(here, '..', 'src/components/landing/SiteHeader.tsx'), 'utf8');
const publicLayout = readFileSync(join(here, '..', 'src/layouts/PublicLayout.tsx'), 'utf8');

test('homepage has a skip link before the header, targeting main', () => {
  const skipAt = landing.indexOf('<a href="#main-content" className="skip-link">Skip to main content</a>');
  assert.notEqual(skipAt, -1, 'skip link present (was: none on homepage)');
  const headerAt = landing.indexOf('<SiteHeader />');
  assert.notEqual(headerAt, -1, 'SiteHeader rendered');
  assert.ok(skipAt < headerAt, 'skip link is before the header nav it bypasses');
});

test('header and footer are top-level landmarks, not nested in main', () => {
  const mainOpenAt = landing.search(/<main[\s>]/);
  const mainCloseAt = landing.indexOf('</main>');
  assert.notEqual(mainOpenAt, -1, 'main landmark present');
  assert.notEqual(mainCloseAt, -1, 'main landmark closed');
  assert.equal(landing.match(/<main[\s>]/g)?.length, 1, 'exactly one main landmark');
  assert.ok(landing.indexOf('<SiteHeader />') < mainOpenAt,
    'SiteHeader (banner) sits before/outside main');
  assert.ok(landing.indexOf('<SiteFooter />') > mainCloseAt,
    'SiteFooter (contentinfo) sits after/outside main');
  assert.ok(landing.indexOf('<StickyCta />') > mainCloseAt,
    'sticky CTA is chrome, not main content');
  assert.ok(landing.indexOf('<ExitIntentPopup />') > mainCloseAt,
    'exit-intent dialog is chrome, not main content');
});

test('main is the skip target: id + programmatic focus, visuals kept on wrapper', () => {
  const mainTag = landing.slice(landing.search(/<main[\s>]/), landing.search(/<main[\s>]/) + 200);
  assert.match(mainTag, /id="main-content"/, 'main carries the skip target id');
  assert.match(mainTag, /tabIndex=\{-1\}/, 'main can take focus from the skip link');
  assert.match(landing, /<div className="landing min-h-screen bg-background">/,
    'landing/min-height/background classes kept on the wrapper (no visual change)');
});

test('active nav route is exposed with aria-current, desktop and mobile', () => {
  const occurrences = header.match(/aria-current=\{pathname === n\.to \? 'page' : undefined\}/g) ?? [];
  assert.equal(occurrences.length, 2,
    'desktop nav and mobile menu both mark the current page (was: bold text only)');
});

test('guard: PublicLayout pattern and header menu disclosure stay intact', () => {
  assert.match(publicLayout, /<a href="#main-content" className="skip-link">Skip to main content<\/a>/,
    'other public pages keep their skip link');
  assert.match(header, /aria-expanded=\{menuOpen\}/, 'mobile menu disclosure state kept');
  assert.match(header, /aria-label=\{menuOpen \? 'Close menu' : 'Open menu'\}/,
    'mobile menu button name kept');
});
