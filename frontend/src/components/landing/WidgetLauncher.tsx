import { useEffect } from 'react';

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
    const configured = (
      import.meta.env.VITE_WIDGET_TENANT_ID as string | undefined
    )?.trim();
    // Hard guard: seeded demo slugs must never boot in production, even
    // if a stale VITE_WIDGET_TENANT_ID still points at one.
    const DEMO_SLUGS = ['burflow-saas', 'demo-tenant', 'demo-ecommerce'];
    const tenantId =
      configured && !DEMO_SLUGS.includes(configured) ? configured : undefined;
    const apiUrl = (import.meta.env.VITE_WIDGET_API_URL as string | undefined) || '';
    if (!tenantId || document.getElementById(SCRIPT_ID)) return;

    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('link');
      style.id = STYLE_ID;
      style.rel = 'stylesheet';
      style.href = WIDGET_CDN + '/widget/styles.css';
      document.head.appendChild(style);
    }

    const script = document.createElement('script');
    script.id = SCRIPT_ID;
    // Cache-bust so users always get the latest widget bundle after deploys
    script.src = WIDGET_CDN + '/widget/widget.js?v=' + Date.now();
    script.async = true;
    // The widget's autoInit reads these attributes and bootstraps itself.
    script.setAttribute('data-tenant-id', tenantId);
    if (apiUrl) script.setAttribute('data-api-url', apiUrl);
    script.setAttribute('data-primary-color', '#006248');
    script.setAttribute('data-position', 'bottom-right');
    script.setAttribute('data-title', 'BurFlow');
    document.body.appendChild(script);

    // Clean up when this component unmounts so the widget doesn't linger
    // and cause duplicate windows if another component mounts a widget.
    return () => {
      const widget = (window as any).__BurFlowWidgetInstance as
        { destroy?: () => void; unmount?: () => void } | undefined;
      widget?.destroy?.() ?? widget?.unmount?.();
      document.getElementById(SCRIPT_ID)?.remove();
      document.getElementById(STYLE_ID)?.remove();
    };
  }, []);

  return null;
}
