import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// Team4 2026-12-24 20:32 PKT — Europe (de/fr/nl) locale formatting.
// Dashboard copy is English, but date/number conventions must follow the
// owner's browser locale: most dashboard code already passes undefined /
// [] (browser locale), while a class of helpers hardcoded 'en-US'/'en'/
// 'en-GB', so a German/French/Dutch owner saw US month names, weekday
// labels, 12-hour times and 1,234.56 grouping in some panels and local
// conventions in others on the same screen. Fix: no hardcoded English
// locale in owner/dashboard formatting; undefined = browser locale.
// Marketing/blog/tool USD surfaces are out of scope for this slice.

const SRC = new URL('../src', import.meta.url).pathname;
const SCOPED = ['pages/admin', 'components/dashboard', 'components/dash', 'utils'];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

test('de/fr/nl conventions really differ from en-US (defect is user-visible)', () => {
  const d = new Date(Date.UTC(2026, 11, 24, 15, 30));
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  assert.notEqual(d.toLocaleDateString('de-DE', opts), d.toLocaleDateString('en-US', opts));
  assert.notEqual((1234.56).toLocaleString('de-DE', { minimumFractionDigits: 2 }), '1,234.56');
  assert.notEqual((1234.56).toLocaleString('fr-FR', { minimumFractionDigits: 2 }), '1,234.56');
  assert.notEqual((1234.56).toLocaleString('nl-NL', { minimumFractionDigits: 2 }), '1,234.56');
});

test('no hardcoded English locale in dashboard/admin date-number formatting', () => {
  const offenders: string[] = [];
  for (const scope of SCOPED) {
    for (const file of walk(join(SRC, scope))) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (/(toLocale\w*|Intl\.\w*Format)\(\s*'(en|en-US|en-GB)'/.test(line)) {
          offenders.push(`${relative(SRC, file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
  }
  assert.deepEqual(offenders, [], `hardcoded English locale:\n${offenders.join('\n')}`);
});

test('every native select has an accessible name (id or aria-label)', () => {
  const offenders: string[] = [];
  let count = 0;
  for (const file of walk(SRC)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/<select\b/g)) {
      count += 1;
      // Opening tag may contain arrow functions; scan a bounded window.
      const window_ = src.slice(m.index, m.index + 900);
      const tagEnd = window_.search(/\n\s*>/);
      const tag = tagEnd === -1 ? window_ : window_.slice(0, tagEnd);
      const before = src.slice(Math.max(0, m.index - 300), m.index);
      const wrapped = /<label\b[^>]*>(?:(?!<\/label>)[\s\S])*$/.test(before);
      if (!wrapped && !/\b(id|aria-label|aria-labelledby)=/.test(tag)) {
        offenders.push(`${relative(SRC, file)} @${m.index}`);
      }
    }
  }
  assert.ok(count >= 20, `expected many selects, saw ${count}`);
  assert.deepEqual(offenders, [], `unlabelled selects: ${offenders.join(', ')}`);
});
