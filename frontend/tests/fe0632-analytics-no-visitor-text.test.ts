// Team 4 2026-12-26 06:32 PKT — visitor-typed text in analytics props.
// 0432 future plan flagged ExitIntent track() raw `url`; audit found the
// class at 4 call sites: ExitIntent submitted/error {url}, landing
// scan_submit {url}, UrlToMarkdown convert_url {url: trimmed}, and
// NameGenerator {seed} (visitor-typed keyword). A typed URL can carry
// path/query tokens and userinfo; none of it belongs in a third-party
// analytics event (PostHog EU) when the lead itself already goes to
// BurFlow's own API by design. Fix: call sites send shape only
// (hasEmail/hasSeed booleans, counts, actions), and track() strips
// visitor-text keys as defense-in-depth so a future call site cannot
// reintroduce the class. Source-wiring evidence only — no live
// PostHog/browser claim; whether VITE_POSTHOG_API_KEY is configured
// in production is unknown from here, and analytics on/off + consent
// banner stays Burhan's decision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, '..', 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

// Every track()/trackOnce() call's argument text (calls are single-line
// in this codebase; the lib definition itself is excluded).
function trackCalls(): { file: string; call: string }[] {
  const calls: { file: string; call: string }[] = [];
  for (const file of walk(SRC)) {
    if (file.endsWith(join('lib', 'analytics.ts'))) continue;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/\btrack(?:Once)?\(.*\)/);
      if (m) calls.push({ file: relative(SRC, file), call: m[0] });
    }
  }
  return calls;
}

test('no track() call sends a raw visitor URL or typed seed', () => {
  const offenders = trackCalls().filter(({ call }) =>
    /[{,]\s*url\s*[,}]/.test(call) || /\burl\s*:/.test(call)
    || /\bwebsiteUrl\s*:/.test(call) || /\bseed\s*:/.test(call)
    || /\bemail\s*:/.test(call));
  assert.deepEqual(offenders, [],
    `raw visitor text in analytics props: ${JSON.stringify(offenders)}`);
});

test('track() strips visitor-text keys before forwarding (defense in depth)', () => {
  const analytics = readFileSync(join(SRC, 'lib', 'analytics.ts'), 'utf8');
  assert.match(analytics, /VISITOR_TEXT_KEYS|stripVisitorText|sanitizeAnalyticsProps/,
    'a named sanitizer exists in lib/analytics.ts');
  for (const key of ['url', 'websiteUrl', 'email', 'seed']) {
    assert.match(analytics, new RegExp(`['"]${key}['"]`),
      `denylist covers '${key}'`);
  }
  assert.match(analytics, /props = \w+\(props\)/,
    'track() sanitizes props before capture/console');
});

test('events still fire with shape-only props (guards)', () => {
  const all = trackCalls().map(({ call }) => call).join('\n');
  assert.match(all, /track\('scan_submit'\)/, 'scan_submit still tracked');
  assert.match(all, /exit_intent_popup_submitted', \{ hasEmail: !!email \}/,
    'exit-intent submitted keeps hasEmail boolean');
  assert.match(all, /action: 'convert_url'/, 'convert_url action kept');
  assert.match(all, /action: 'generate_names', count: list\.length, hasSeed:/,
    'generate_names keeps count + hasSeed boolean');
});
