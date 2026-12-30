/**
 * Security150: lead-generator extension opens scraped websites in real
 * browser tabs with no public-host guard (browser-side SSRF).
 *
 * extension/background.js takes the `website` field scraped from Google
 * Search/Maps listings (attacker-influenced: a listing's website is
 * whatever its owner set) and, on "find emails", opens it in a real
 * background tab in the operator's browser, injects a script, and reads
 * the rendered page text/HTML back into the lead list/CSV. Nothing
 * checked the target: a listing pointing at http://192.168.1.1/,
 * http://localhost:<port>/... or http://169.254.169.254/ made the
 * operator's own browser issue that GET from inside their network
 * (side-effecting intranet URLs included — the batch path keeps the
 * full path/query) and exfiltrated whatever the intranet page rendered
 * (emails in admin/dev-server pages) into the export. Non-http schemes
 * and credential-bearing URLs were likewise passed to chrome.tabs.create
 * verbatim. Every server-side fetcher in this repo goes through the
 * ssrf-guard public-host rules; the extension was the missed surface.
 *
 * Fix: isPublicWebsiteUrl mirrors the ssrf-guard literal rules
 * (http/https only, no embedded credentials, standard port only, no
 * private/loopback/link-local/reserved IP literal, no localhost/.local/
 * .internal-style names) and extractEmailsFromUrl — the single choke
 * point for the batch and inspect/contact-path flows — refuses before
 * creating the tab, and re-checks the tab's final URL after load so a
 * public site redirecting into the LAN is never script-read.
 * Residual (honest): a public hostname that resolves to a private
 * address via DNS still navigates (the extension has no DNS/pinning
 * API); the guard stops literal/local-name targets and redirect
 * content-reads, matching the literal half of ssrf-guard.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const backgroundSource = readFileSync(
  join(__dirname, '../../../../../extension/background.js'),
  'utf8',
);

// background.js is an extension service worker (chrome.* at top level),
// so lift the pure guard block out of the source and evaluate it.
function loadGuard(): (rawUrl: unknown) => boolean {
  const start = backgroundSource.indexOf('// ── Public-website guard');
  expect(start).toBeGreaterThanOrEqual(0);
  const end = backgroundSource.indexOf('// ── Tab Helpers', start);
  expect(end).toBeGreaterThan(start);
  const block = backgroundSource.slice(start, end);
  return new Function(`${block}; return isPublicWebsiteUrl;`)() as (
    rawUrl: unknown,
  ) => boolean;
}

const isPublicWebsiteUrl = loadGuard();

describe('security150 extension intranet tab guard', () => {
  it('private / loopback / link-local IPv4 literals are refused', () => {
    for (const evil of [
      'http://127.0.0.1/',
      'http://127.0.0.1:11434/api/delete?x=1',
      'http://10.0.0.5/admin',
      'http://172.16.3.4/',
      'http://172.31.255.255/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/',
      'http://0.0.0.0/',
      'http://198.18.0.1/',
      'http://224.0.0.1/',
      // WHATWG URL normalises these spellings to 127.0.0.1.
      'http://2130706433/',
      'http://0x7f000001/',
      'http://0177.0.0.1/',
    ]) {
      expect(isPublicWebsiteUrl(evil), evil).toBe(false);
    }
  });

  it('local names and private IPv6 literals are refused', () => {
    for (const evil of [
      'http://localhost/',
      'http://localhost:3000/admin',
      'http://printer.local/',
      'http://nas.home.arpa/',
      'http://intranet.internal/',
      'http://[::1]/',
      'http://[::]/',
      'http://[fe80::1]/',
      'http://[fd00::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
      'http://[64:ff9b::a9fe:a9fe]/',
    ]) {
      expect(isPublicWebsiteUrl(evil), evil).toBe(false);
    }
  });

  it('non-http schemes, credentials and non-standard ports are refused', () => {
    for (const evil of [
      'file:///etc/passwd',
      'chrome://extensions',
      'data:text/html,<h1>hi</h1>',
      'javascript:alert(1)',
      'ftp://acme.example/',
      'https://user:pass@acme.example/',
      'https://acme.example:2379/',
      'http://acme.example:8080/',
      'not a url',
      '',
      undefined,
      null,
      42,
    ]) {
      expect(isPublicWebsiteUrl(evil), String(evil)).toBe(false);
    }
  });

  it('ordinary public business websites still pass', () => {
    for (const good of [
      'https://acme.example/',
      'https://www.acme.example/contact?ref=maps',
      'http://acme.example/',
      'https://acme.example:443/',
      'http://acme.example:80/about',
      'https://8.8.8.8/',
      'https://[2606:4700:4700::1111]/',
      'https://sub.domain.acme.example/pricing',
    ]) {
      expect(isPublicWebsiteUrl(good), good).toBe(true);
    }
  });

  it('extractEmailsFromUrl guards before tab creation and re-checks the final URL', () => {
    const fnStart = backgroundSource.indexOf('async function extractEmailsFromUrl');
    expect(fnStart).toBeGreaterThanOrEqual(0);
    const fnEnd = backgroundSource.indexOf('// ── Full Business Inspection', fnStart);
    const fn = backgroundSource.slice(fnStart, fnEnd);
    const guardAt = fn.indexOf('isPublicWebsiteUrl(url)');
    const createAt = fn.indexOf('chrome.tabs.create');
    expect(guardAt).toBeGreaterThanOrEqual(0);
    expect(createAt).toBeGreaterThan(guardAt);
    // Redirect-to-LAN: the loaded tab's final URL is re-checked before
    // any script injection reads the page.
    const finalCheckAt = fn.indexOf('isPublicWebsiteUrl(finalTab');
    const scriptAt = fn.indexOf('chrome.scripting.executeScript');
    expect(finalCheckAt).toBeGreaterThanOrEqual(0);
    expect(scriptAt).toBeGreaterThan(finalCheckAt);
  });
});
