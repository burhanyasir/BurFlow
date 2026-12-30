/**
 * Render-time guard for stored user-supplied website values.
 *
 * The API normalizes website URLs on write (signup + tenant routes),
 * but rows written before that — or by another writer — can still
 * hold `data:text/html`, `javascript:` or credential-bearing values.
 * React blocks javascript: hrefs, not data:. Anything linkified from
 * storage must pass through here first; undefined means render the
 * value as inert text, never as a link. Mirrors the write-side rule
 * in engine/packages/saas-api/src/utils/website-url.ts, including
 * security133: a private/loopback/link-local/local host
 * (192.168.1.1, 169.254.169.254, router.local) planted at signup
 * must stay inert in the owner's dashboard instead of linkifying
 * into the owner's own LAN.
 */
import { isPrivateHostname } from './branding-safe.ts';
export function safeWebsiteHref(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.trim();
  if (!clean) return undefined;
  let url: URL;
  try { url = new URL(clean); } catch { return undefined; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username || url.password) return undefined;
  if (!url.hostname || isPrivateHostname(url.hostname)) return undefined;
  return clean;
}

/**
 * Render-time guard for stored email addresses linkified as mailto:.
 * The API email validator accepts the RFC 5322 atext specials `?`, `=`,
 * `&` and `%` in the local part, so a stored lead/signup address can be
 * `a?cc=attacker%40evil.example&subject=...@shop.example`. Interpolated
 * raw into `mailto:${email}`, a mail client parses everything after `?`
 * as headers — the staff member who clicks gets a compose window with
 * the attacker's cc/subject/body prefilled (security124). Percent-encode
 * the header delimiters (and `%` first, so a stored `%40` cannot decode
 * into a second address); ordinary addresses stay readable.
 *
 * The comma is a recipient separator too (security130, mirroring the
 * widget sanitizer in security127): the LLM lead-capture path stores
 * model-extracted addresses under a loose boundary check, so
 * `a,attacker@evil.example` reaches the lead inbox verbatim and an
 * unencoded comma would add the attacker as a second recipient.
 * `"` / `<` / `>` are encoded as well: this href is also interpolated
 * into an HTML string by the signature generator, where a raw quote
 * breaks out of the attribute. None of these is valid in an atext
 * local part, so ordinary addresses are unchanged.
 */
export function safeMailtoHref(value: unknown): string {
  const clean = typeof value === 'string' ? value.trim() : '';
  const encoded = clean
    .replace(/%/g, '%25')
    .replace(/\?/g, '%3F')
    .replace(/&/g, '%26')
    .replace(/#/g, '%23')
    .replace(/=/g, '%3D')
    .replace(/,/g, '%2C')
    .replace(/"/g, '%22')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
    .replace(/\s/g, '%20');
  return `mailto:${encoded}`;
}

/**
 * Render-time guard for stored phone numbers linkified as tel:.
 * Anything after `;` or `,` is a dial-string parameter (extension,
 * pause-and-dial), so strip to the dialable characters only.
 */
export function safeTelHref(value: unknown): string {
  const clean = typeof value === 'string' ? value.split(/[;,]/)[0] : '';
  return `tel:${clean.replace(/[^+\d]/g, '')}`;
}
