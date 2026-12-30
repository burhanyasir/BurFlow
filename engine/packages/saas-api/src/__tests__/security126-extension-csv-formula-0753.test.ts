/**
 * Security126: lead-generator extension CSV formula injection.
 *
 * extension/popup.js exports scraped Google Search/Maps leads to CSV.
 * Business name, address, website, socials and the source query are
 * attacker-influenced (a listing/search title is whatever the business
 * or page author set), but csvEscape only quoted commas/quotes/newlines.
 * A name like `=HYPERLINK("https://evil.example","click")` or
 * `+2+2` / `@SUM(...)` therefore landed in the export as a live
 * spreadsheet formula for whoever opened it. The API and frontend CSV
 * mirrors (utils/csv-formatter.ts, frontend/src/lib/csv.ts) already
 * prefix such cells with an apostrophe; the extension was the missed
 * third exporter. It also left rating/reviews/dateScraped unescaped
 * and did not quote bare CR, so a stored lead could break rows.
 *
 * Fix: csvEscape mirrors the shared rule (formula prefix after optional
 * whitespace/tab/CR, plain negative numbers untouched, quote on
 * comma/quote/CR/LF) and every exported field goes through it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const popupSource = readFileSync(
  join(__dirname, '../../../../../extension/popup.js'),
  'utf8',
);

// popup.js is a browser script (DOM/chrome at top level), so lift the
// pure csvEscape function out of the source and evaluate it directly.
function loadCsvEscape(): (val: unknown) => string {
  const start = popupSource.indexOf('function csvEscape');
  expect(start).toBeGreaterThanOrEqual(0);
  const end = popupSource.indexOf('\n}\n', start);
  expect(end).toBeGreaterThan(start);
  const fnSource = popupSource.slice(start, end + 3);
  return new Function(`${fnSource}; return csvEscape;`)() as (val: unknown) => string;
}

const csvEscape = loadCsvEscape();

describe('security126 extension CSV formula injection', () => {
  it('formula-leading scraped fields are prefixed inert', () => {
    for (const evil of [
      '=HYPERLINK("https://evil.example","click")',
      '=2+2',
      '+2+2',
      '@SUM(1+1)',
      '-2+2',
      '  =2+2',
      '\t=2+2',
      '\r=2+2',
    ]) {
      const out = csvEscape(evil);
      // Apostrophe prefix (inside quotes when quoting is also needed).
      expect(out.replace(/^"/, '').startsWith("'")).toBe(true);
      expect(out).not.toMatch(/^"?[=+@-]/);
    }
  });

  it('plain negative numbers and ordinary fields stay untouched', () => {
    expect(csvEscape('-42')).toBe('-42');
    expect(csvEscape('-4.5')).toBe('-4.5');
    expect(csvEscape('Acme Corp')).toBe('Acme Corp');
    expect(csvEscape('+1 555 000 1234')).toBe("'+1 555 000 1234");
    expect(csvEscape('info@acme.example')).toBe('info@acme.example');
  });

  it('comma, quote, CR and LF force quoting with doubled quotes', () => {
    expect(csvEscape('Acme, Inc.')).toBe('"Acme, Inc."');
    expect(csvEscape('Say "hi"')).toBe('"Say ""hi"""');
    expect(csvEscape('line1\nline2')).toBe('"line1\nline2"');
    expect(csvEscape('line1\rline2')).toBe('"line1\rline2"');
    expect(csvEscape('line1\r\n=2+2')).toBe('"line1\r\n=2+2"');
  });

  it('every exported lead field goes through csvEscape', () => {
    for (const field of ['rating', 'reviews', 'dateScraped']) {
      expect(popupSource).toContain(`csvEscape(lead.${field}`);
    }
  });
});
