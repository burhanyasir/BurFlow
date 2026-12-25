import { Router, Request, Response } from 'express';

// Must match render.yaml SITE_URL and the live host; the previous
// default (burflow.vercel.app, no hyphen) pointed sitemap locs at a
// different host whenever SITE_URL was unset.
const DEFAULT_SITE_URL = 'https://bur-flow.vercel.app';

/** Canonicalise a SITE_URL candidate for sitemap <loc> values.
 *  Only an http/https origin with an optional path prefix is
 *  honoured; anything else (no scheme, query/hash, userinfo,
 *  internal whitespace, non-http scheme) is ignored for the
 *  default instead of going raw into the XML. Padded values and
 *  trailing slashes are trimmed, host case is normalised by URL.
 *  validate-env mirrors this exactly. */
export function resolveSiteUrl(raw?: string): string {
  const v = (raw || '').trim();
  if (!v || /\s/.test(v)) return DEFAULT_SITE_URL;
  try {
    const u = new URL(v);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:')
      || u.username || u.password || u.search || u.hash) {
      return DEFAULT_SITE_URL;
    }
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return DEFAULT_SITE_URL;
  }
}

interface SitemapEntry {
  path: string;
  changefreq: 'daily' | 'weekly' | 'monthly';
  priority: string;
}

const STATIC_ROUTES: SitemapEntry[] = [
  { path: '/', changefreq: 'daily', priority: '1.0' },
  { path: '/demo', changefreq: 'weekly', priority: '0.8' },
  { path: '/pricing', changefreq: 'weekly', priority: '0.8' },
  { path: '/signup', changefreq: 'monthly', priority: '0.6' },
  { path: '/blog', changefreq: 'weekly', priority: '0.7' },
  { path: '/compare', changefreq: 'weekly', priority: '0.7' },
  { path: '/features', changefreq: 'monthly', priority: '0.6' },
  { path: '/about', changefreq: 'monthly', priority: '0.5' },
  { path: '/contact', changefreq: 'monthly', priority: '0.5' },
  { path: '/faq', changefreq: 'monthly', priority: '0.5' },
];

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function createSitemapRoutes(options?: { siteUrl?: string }): Router {
  const router = Router();
  const baseUrl = resolveSiteUrl(options?.siteUrl || process.env.SITE_URL);
  const lastmod = new Date().toISOString().slice(0, 10);

  router.get('/sitemap.xml', (_req: Request, res: Response) => {
    const urls = STATIC_ROUTES
      .map((route) => [
        '  <url>',
        `    <loc>${escapeXml(baseUrl + route.path)}</loc>`,
        `    <lastmod>${lastmod}</lastmod>`,
        `    <changefreq>${route.changefreq}</changefreq>`,
        `    <priority>${route.priority}</priority>`,
        '  </url>',
      ].join('\n'))
      .join('\n');

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      urls,
      '</urlset>',
      '',
    ].join('\n');

    res.set('Content-Type', 'application/xml; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=86400');
    res.status(200).send(xml);
  });

  return router;
}