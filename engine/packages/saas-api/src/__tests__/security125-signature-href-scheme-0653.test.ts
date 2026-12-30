/**
 * Security125: email-signature generator href scheme / style injection.
 *
 * buildSignatureHtml (frontend/src/lib/tools/names.ts) escaped the
 * website/LinkedIn values for HTML but never checked the URL scheme,
 * and interpolated accentColor raw into style attributes. The page
 * renders the result with dangerouslySetInnerHTML and offers it for
 * copying into mail clients, so a website value of
 * `javascript:alert(document.domain)` (or data:text/html / vbscript:)
 * became a live script href in the preview and in the copied
 * signature, and an accentColor carrying a quote broke out of the
 * style attribute. security124 already fenced the mailto:/tel: sinks
 * in this same builder; the http(s) sinks and the colour were left.
 *
 * Fix: website/LinkedIn go through safeWebsiteHref (http/https only,
 * no credentials; a bare domain is upgraded to https:// so the common
 * "acme.com" entry keeps working) and render as inert text when
 * unsafe; accentColor must be a plain hex colour or the default is
 * used.
 */
import { describe, it, expect } from 'vitest';
// @ts-ignore - frontend module, plain TS
import { buildSignatureHtml } from '../../../../../frontend/src/lib/tools/names';

function escapeHtmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const base = {
  name: 'Jane Cooper', role: 'Head of Growth', company: 'Acme Inc.',
  email: 'jane@acme.example', phone: '+1 555 000 1234',
  website: '', linkedin: '', accentColor: '#3B82F6',
};

describe('security125 signature href scheme injection', () => {
  it('javascript:/data:/vbscript: website never becomes an href', () => {
    for (const evil of [
      'javascript:alert(document.domain)',
      'JaVaScRiPt:alert(1)',
      '  javascript:alert(1)  ',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
    ]) {
      const html = buildSignatureHtml({ ...base, website: evil });
      expect(html.toLowerCase()).not.toContain('href="javascript:');
      expect(html.toLowerCase()).not.toContain('href="data:');
      expect(html.toLowerCase()).not.toContain('href="vbscript:');
      // The value still shows as inert text, not silently dropped.
      expect(html).toContain(escapeHtmlText(evil));
    }
  });

  it('javascript: LinkedIn never becomes an href', () => {
    const html = buildSignatureHtml({ ...base, linkedin: 'javascript:alert(1)' });
    expect(html.toLowerCase()).not.toContain('href="javascript:');
    expect(html).toContain('LinkedIn');
  });

  it('credential-bearing website URL is not linkified', () => {
    const html = buildSignatureHtml({ ...base, website: 'https://user:pass@acme.example/' });
    expect(html).not.toContain('href="https://user:pass@');
  });

  it('accentColor cannot break out of the style attribute', () => {
    const html = buildSignatureHtml({
      ...base,
      accentColor: 'red" onclick="alert(1)',
    });
    expect(html).not.toContain('onclick');
    expect(html).toContain('#3B82F6');
  });

  it('ordinary https website/LinkedIn and hex colour are unchanged', () => {
    const html = buildSignatureHtml({
      ...base,
      website: 'https://acme.example/pricing',
      linkedin: 'https://linkedin.example/in/janecooper',
      accentColor: '#10B981',
    });
    expect(html).toContain('href="https://acme.example/pricing"');
    expect(html).toContain('href="https://linkedin.example/in/janecooper"');
    expect(html).toContain('border-left:3px solid #10B981');
    expect(html).toContain('href="mailto:jane@acme.example"');
  });

  it('bare domain website is upgraded to an https link', () => {
    const html = buildSignatureHtml({ ...base, website: 'acme.example/pricing' });
    expect(html).toContain('href="https://acme.example/pricing"');
  });
});
