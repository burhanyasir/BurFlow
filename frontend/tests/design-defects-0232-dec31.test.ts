// Team 19/18/4 2026-12-31 02:32 PKT — VM visual design defects
// (hunt-0153): "Powered byBurFlow" footer, "For growing sites"
// duplicated on Starter/Pro pricing cards, LIVE SCAN PREVIEW low
// contrast, sticky header overlap, connection-error toast over
// the chat input (widget side covered in the widget package).
// Source-wiring + computed-contrast evidence only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// oklch -> relative luminance (linear sRGB), WCAG contrast ratio.
function luminance(L: number, C: number, hDeg: number): number {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}
const contrast = (fg: [number, number, number], bg: [number, number, number]) => {
  const [hi, lo] = [luminance(...fg), luminance(...bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
function token(css: string, name: string): [number, number, number] {
  const m = css.match(new RegExp(`${name}:\\s*oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`));
  assert.ok(m, `token ${name} not found`);
  return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])];
}

test('pricing notes are unique per plan; popular footer is not a duplicate note', () => {
  const plans = read('src/lib/plans.ts');
  const notes = [...plans.matchAll(/note: '([^']+)'/g)].map((m) => m[1]);
  assert.equal(notes.length, 4);
  assert.equal(new Set(notes).size, 4, `duplicate plan notes: ${notes.join(' | ')}`);
  const landing = read('src/pages/landing/LandingPageV3.tsx');
  assert.ok(!landing.includes('For growing sites'), 'hardcoded duplicate note still on landing');
  assert.ok(landing.includes('Most popular plan'));
  // Prices untouched by the copy fix.
  for (const price of ['monthlyPrice: 0', 'monthlyPrice: 29', 'monthlyPrice: 49', 'monthlyPrice: 99']) {
    assert.ok(plans.includes(price), price);
  }
});

test('eyebrow (LIVE SCAN PREVIEW) clears WCAG AA in light and dark, landing + dashboard', () => {
  const landingCss = read('src/styles/landing.css');
  const dashCss = read('src/styles/dashboard.css');
  // Landing: accent-foreground on white scan card (light) and on
  // dark surface (dark block redefines the token).
  const light = contrast(token(landingCss, '--lp-accent-foreground'), [1, 0, 0]);
  assert.ok(light >= 4.5, `landing eyebrow light ${light.toFixed(2)} < 4.5`);
  const darkBlock = landingCss.slice(landingCss.indexOf('.landing.dark'));
  const dark = contrast(token(darkBlock, '--lp-accent-foreground'), token(darkBlock, '--lp-surface'));
  assert.ok(dark >= 4.5, `landing eyebrow dark ${dark.toFixed(2)} < 4.5`);
  // Dashboard eyebrow shares the accent-foreground token.
  const dashLight = contrast(token(dashCss, '--accent-foreground'), [1, 0, 0]);
  assert.ok(dashLight >= 4.5, `dashboard eyebrow light ${dashLight.toFixed(2)} < 4.5`);
  const dashDarkBlock = dashCss.slice(dashCss.indexOf('.dark {'));
  const dashDark = contrast(token(dashDarkBlock, '--accent-foreground'), token(dashDarkBlock, '--surface'));
  assert.ok(dashDark >= 4.5, `dashboard eyebrow dark ${dashDark.toFixed(2)} < 4.5`);
  // Both eyebrow rules: 12px/700, no ember token left.
  for (const css of [landingCss, dashCss]) {
    const rule = css.match(/\.eyebrow \{([^}]+)\}/)![1];
    assert.ok(rule.includes('font-size: 0.75rem'), rule);
    assert.ok(rule.includes('font-weight: 700'), rule);
    assert.ok(!/color:[^;]*ember/.test(rule), rule);
  }
  // On-dark CTA eyebrow goes through the variable (a Tailwind
  // text-* utility cannot beat the unlayered .landing .eyebrow).
  assert.ok(landingCss.includes('.landing .eyebrow-on-dark'));
  assert.ok(read('src/pages/landing/LandingPageV3.tsx').includes('eyebrow eyebrow-on-dark'));
});

test('sticky header: anchor targets clear the h-16 header; scrolled header opaque', () => {
  const landingCss = read('src/styles/landing.css');
  assert.ok(/\.landing \[id\] \{\s*scroll-margin-top: 5rem;/.test(landingCss));
  const header = read('src/components/landing/SiteHeader.tsx');
  assert.ok(header.includes('sticky top-0'));
  assert.ok(header.includes("'border-hairline bg-background shadow-soft'"), 'scrolled header must be opaque');
  assert.ok(!header.includes('bg-background/95'), 'translucent scrolled header shows content through');
});

test('powered-by footers: readable size, no opacity-muted text, space intact', () => {
  for (const file of ['src/components/landing/ChatWidgetDemo.tsx', 'src/components/landing/LandingChatWidget.tsx']) {
    const src = read(file);
    assert.ok(src.includes('Powered by BurFlow'), file);
    assert.ok(!src.includes('byBurFlow'), file);
    const footerLine = src.split('\n').find((l) => l.includes('Powered by BurFlow'))!;
    assert.ok(footerLine.includes('text-[11px] text-muted-foreground'), `${file}: ${footerLine.trim()}`);
    assert.ok(!/text-muted-foreground\//.test(footerLine), `${file} footer still faded`);
  }
});
