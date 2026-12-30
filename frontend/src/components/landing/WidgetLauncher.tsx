import { useEffect } from 'react';
import { resolveHomepageTenantId } from '../../lib/homepage-tenant';

declare global {
  interface Window {
    initChatWidget?: (config: Record<string, unknown>) => void;
  }
}

const SCRIPT_ID = 'burflow-widget-script';
const STYLE_ID = 'burflow-widget-styles';

// No fallback tenant: the homepage widget only boots for a real
// BurFlow-owned tenant configured via VITE_WIDGET_TENANT_ID at build
// time. When it is unset the widget stays off rather than silently
// serving a seeded demo tenant (which production rejects anyway).
// Serve widget from the same origin so Vercel's prebuild sync-widget.js
// always provides the latest bundle. Falling back to Render CDN if needed.
const WIDGET_CDN = '';

export function WidgetLauncher() {
  useEffect(() => {
    // Tokenless bootstrap: the widget exchanges the public tenant id for a
    // fresh widget token at runtime. Configure via .env.development:
    //   VITE_WIDGET_TENANT_ID=<tenant id or slug>
    const apiUrl = (import.meta.env.VITE_WIDGET_API_URL as string | undefined) || '';
    let cancelled = false;
    // Start almost immediately: idle deferral (up to 1.5s) plus the
    // tenant resolve made the bubble visibly late on the homepage.
    let idleId: number | undefined;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
    void resolveHomepageTenantId().then((tenantId) => {
      if (cancelled || !tenantId || document.getElementById(SCRIPT_ID)) return;

    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('link');
      style.id = STYLE_ID;
      style.rel = 'stylesheet';
      style.href = WIDGET_CDN + '/widget/styles.css';
      document.head.appendChild(style);
    }

    const script = document.createElement('script');
    script.id = SCRIPT_ID;
    // Stable URL so the bundle is cacheable between visits; deploys
    // roll out via normal cache revalidation, not a per-load bust
    // that forced a full re-download before the bubble could appear.
    script.src = WIDGET_CDN + '/widget/widget.js';
    script.async = true;
    // The widget's autoInit reads these attributes and bootstraps itself.
    script.setAttribute('data-tenant-id', tenantId);
    if (apiUrl) script.setAttribute('data-api-url', apiUrl);
    script.setAttribute('data-primary-color', '#006248');
    script.setAttribute('data-position', 'bottom-right');
    script.setAttribute('data-title', 'BurFlow');
    // Same header avatar slot as tenant widgets (WagBreeze logo):
    // BurFlow's own mark, not a bare header.
    script.setAttribute('data-logo-url', '/favicon.svg');
    document.body.appendChild(script);
    });
    };
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(start, { timeout: 300 });
    } else {
      timerId = setTimeout(start, 50);
    }

    // Clean up when this component unmounts so the widget doesn't linger
    // and cause duplicate windows if another component mounts a widget.
    return () => {
      cancelled = true;
      if (idleId !== undefined) window.cancelIdleCallback?.(idleId);
      if (timerId !== undefined) clearTimeout(timerId);
      const widget = (window as any).__BurFlowWidgetInstance as
        { destroy?: () => void; unmount?: () => void } | undefined;
      widget?.destroy?.() ?? widget?.unmount?.();
      document.getElementById(SCRIPT_ID)?.remove();
      document.getElementById(STYLE_ID)?.remove();
    };
  }, []);

  return null;
}
