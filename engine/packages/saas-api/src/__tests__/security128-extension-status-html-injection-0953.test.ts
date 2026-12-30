/**
 * Security128: lead-generator extension popup status HTML injection.
 *
 * extension/popup.js renders every other scraped lead field safely:
 * the preview table goes through escHtml, the template preview and
 * the launch status use textContent. The scraping status was the
 * missed sink — setScrapingStatus assigned its message to
 * statusText.innerHTML, and one caller interpolates the scraped
 * business name verbatim: the EMAIL_PROGRESS listener renders
 * `Checking ${msg.business}…`, where background.js forwards
 * b.name, the Google Search/Maps listing title content.js read
 * from the page. A listing named e.g.
 * `<a href="https://evil.example">Verify your account</a>` or
 * `<img src="https://evil.example/pixel">` therefore became live
 * markup inside the privileged extension popup (phishing link /
 * tracking pixel / UI redress in the operator's own tool; MV3's
 * default CSP blocks inline script, not injected links/images).
 * err.message reached the same sink.
 *
 * Fix: setScrapingStatus writes textContent, like setLaunchStatus
 * already does — every caller passes plain text, none passes HTML.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const popupSource = readFileSync(
  join(__dirname, '../../../../../extension/popup.js'),
  'utf8',
);
const backgroundSource = readFileSync(
  join(__dirname, '../../../../../extension/background.js'),
  'utf8',
);

// popup.js is a browser script (DOM/chrome at top level), so lift
// setScrapingStatus out of the source and run it against fake
// status elements that record which sink the message lands in.
function loadSetScrapingStatus() {
  const start = popupSource.indexOf('function setScrapingStatus');
  expect(start).toBeGreaterThanOrEqual(0);
  const end = popupSource.indexOf('\n}\n', start);
  expect(end).toBeGreaterThan(start);
  const fnSource = popupSource.slice(start, end + 3);
  const statusDot = { className: '' };
  const statusText = { innerHTML: '', textContent: '' };
  const setScrapingStatus = new Function(
    'statusDot', 'statusText',
    `${fnSource}; return setScrapingStatus;`,
  )(statusDot, statusText) as (type: string, msg: string) => void;
  return { setScrapingStatus, statusDot, statusText };
}

describe('security128 extension popup status HTML injection', () => {
  it('scraped business name reaches the status sink (attack path is real)', () => {
    // background.js forwards the scraped listing name as msg.business…
    expect(backgroundSource).toContain('business: b.name');
    // …and the popup interpolates it into the status message.
    expect(popupSource).toContain('Checking ${msg.business}');
  });

  it('markup in the status message is rendered as inert text, never HTML', () => {
    const { setScrapingStatus, statusText } = loadSetScrapingStatus();
    const evil = '[1/3] Checking <a href="https://evil.example">Verify</a>'
      + '<img src="https://evil.example/pixel">…';
    setScrapingStatus('active', evil);
    expect(statusText.innerHTML).toBe('');
    expect(statusText.textContent).toBe(evil);
  });

  it('ordinary status messages still render verbatim', () => {
    const { setScrapingStatus, statusDot, statusText } = loadSetScrapingStatus();
    setScrapingStatus('done', '✅ Done — 3 emails found from 5 websites');
    expect(statusText.textContent).toBe('✅ Done — 3 emails found from 5 websites');
    expect(statusText.innerHTML).toBe('');
    expect(statusDot.className).toBe('status-dot done');
    setScrapingStatus('', 'Ready to scrape');
    expect(statusText.textContent).toBe('Ready to scrape');
    expect(statusDot.className).toBe('status-dot');
  });

  it('no caller passes intended HTML to the status sink', () => {
    const calls = popupSource.match(/setScrapingStatus\([^)]*\)/g) || [];
    expect(calls.length).toBeGreaterThan(5);
    for (const call of calls) {
      // Plain-text messages only: no tags outside the definition.
      expect(call).not.toMatch(/<\/?[a-z][^>]*>/i);
    }
  });
});
