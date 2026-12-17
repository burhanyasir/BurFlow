import { SITE_URL } from './site.ts';
import { safeHexColor } from './branding-safe.ts';

/**
 * Single source of truth for every BurFlow widget install snippet
 * (onboarding, dashboard, and public docs).
 *
 * Canonical host: SITE_URL (https://bur-flow.vercel.app). That origin serves
 * the committed widget bundle at /widget/widget.js and proxies /api/* to the
 * API service (see frontend/vercel.json), so one absolute origin covers both
 * the script and data-api-url. Snippets must never be derived from
 * window.location.origin: a snippet copied from a preview/localhost
 * dashboard would otherwise point customers at a dead host.
 *
 * Env overrides are honoured only when they are absolute http(s) URLs;
 * anything else falls back to the canonical host.
 */
function absoluteUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export const WIDGET_API_URL =
  absoluteUrl(import.meta.env?.VITE_WIDGET_API_URL as string | undefined) || SITE_URL;

export const WIDGET_SCRIPT_URL =
  absoluteUrl(import.meta.env?.VITE_WIDGET_CDN_URL as string | undefined) ||
  `${SITE_URL}/widget/widget.js`;

export type WidgetSnippetPlatform = 'vanilla' | 'react' | 'wordpress' | 'shopify' | 'webflow';

export interface WidgetSnippetOptions {
  /** Public tenant identifier (slug) carried by the snippet. */
  tenantId: string;
  primaryColor?: string;
  position?: string;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Escape a value for a single-quoted JS or PHP string literal in a snippet
 * the customer pastes into their own site. Backslashes must be escaped
 * first: escaping only the quote let a stored value like `x\';evil();//`
 * close the literal (the `\\` consumed the escape) and inject code into
 * the React/WordPress snippet.
 */
function escapeSingleQuoted(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

function normalizePosition(position?: string): 'bottom-right' | 'bottom-left' {
  return position === 'left' || position === 'bottom-left' ? 'bottom-left' : 'bottom-right';
}

function scriptTag(options: WidgetSnippetOptions): string {
  // Stored colours from legacy/other-writer rows are only carried into a
  // customer-pasted snippet when they are plain hex; anything else is
  // dropped rather than escaped into code/attribute context.
  const primaryColor = safeHexColor(options.primaryColor);
  const attrs = [
    `src="${escapeAttr(WIDGET_SCRIPT_URL)}"`,
    `data-tenant-id="${escapeAttr(options.tenantId)}"`,
    `data-api-url="${escapeAttr(WIDGET_API_URL)}"`,
    primaryColor ? `data-primary-color="${escapeAttr(primaryColor)}"` : null,
    `data-position="${normalizePosition(options.position)}"`,
  ]
    .filter(Boolean)
    .join(' ');
  return `<script ${attrs}></script>`;
}

/**
 * Build the install snippet for a platform. The snippet carries only the
 * public tenant slug; the widget exchanges it for a short-lived token at
 * runtime, so no expiring credential is pasted into a customer site.
 * There is no published React package — the React tab loads the same script.
 */
export function buildWidgetSnippet(
  platform: WidgetSnippetPlatform | string,
  options: WidgetSnippetOptions,
): string {
  const tag = scriptTag(options);
  const primaryColor = safeHexColor(options.primaryColor);
  switch (platform) {
    case 'react':
      return [
        `// No package to install — load the BurFlow widget script once,`,
        `// e.g. in your root layout / App component.`,
        `import { useEffect } from 'react';`,
        ``,
        `export function BurFlowWidget() {`,
        `  useEffect(() => {`,
        `    if (document.querySelector('script[data-burflow-widget]')) return;`,
        `    const script = document.createElement('script');`,
        `    script.src = '${WIDGET_SCRIPT_URL}';`,
        `    script.dataset.burflowWidget = 'true';`,
        `    script.dataset.tenantId = '${escapeSingleQuoted(options.tenantId)}';`,
        `    script.dataset.apiUrl = '${WIDGET_API_URL}';`,
        ...(primaryColor
          ? [`    script.dataset.primaryColor = '${escapeSingleQuoted(primaryColor)}';`]
          : []),
        `    script.dataset.position = '${normalizePosition(options.position)}';`,
        `    document.body.appendChild(script);`,
        `  }, []);`,
        `  return null;`,
        `}`,
      ].join('\n');
    case 'wordpress':
      return `// Add to your theme's functions.php (or a code-snippets plugin):\nadd_action('wp_footer', function() {\n  echo '${escapeSingleQuoted(tag)}';\n});`;
    case 'shopify':
      return `<!-- In theme.liquid, just before </body> -->\n${tag}`;
    case 'webflow':
      return `<!-- Project Settings → Custom Code → Footer Code -->\n${tag}`;
    case 'vanilla':
    default:
      return `<!-- BurFlow widget -->\n${tag}`;
  }
}

/**
 * Decide whether fetched page HTML actually contains this tenant's widget
 * install: a script reference to the widget bundle AND the tenant slug in a
 * data-tenant-id attribute (or the setAttribute form). Both must be present
 * before anything may claim the widget is live on that page.
 */
export function htmlHasWidgetInstall(html: string, tenantId: string): boolean {
  if (!html || !tenantId) return false;
  // A snippet inside an HTML comment never executes — ignore comments,
  // and require a real script load, not any mention of the bundle path.
  const liveHtml = html.replace(/<!--[\s\S]*?-->/g, '');
  const hasScript = /<script[^>]+src=["'][^"']*\/widget\/widget\.js(?:\?[^"']*)?["']/i.test(liveHtml)
    || /\.src\s*=\s*["'][^"']*\/widget\/widget\.js(?:\?[^"']*)?["']/.test(liveHtml);
  if (!hasScript) return false;
  const escaped = tenantId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const attrPattern = new RegExp(`data-tenant-id\\s*=\\s*["']${escaped}["']`, 'i');
  const setAttrPattern = new RegExp(
    `setAttribute\\(\\s*["']data-tenant-id["']\\s*,\\s*["']${escaped}["']\\s*\\)`,
    'i',
  );
  const datasetPattern = new RegExp(`dataset\\.tenantId\\s*=\\s*["']${escaped}["']`, 'i');
  return attrPattern.test(liveHtml) || setAttrPattern.test(liveHtml) || datasetPattern.test(liveHtml);
}
