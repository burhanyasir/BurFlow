import { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { Button } from '../../../../components/ui/Button';
import { buildWidgetSnippet, WIDGET_API_URL, WIDGET_SCRIPT_URL } from '../../../../lib/widget-snippet';

interface Props {
  agentId: string;
  widgetToken: string | null;
  snippet: string | null;
  primaryColor: string;
  onGenerateToken: () => Promise<string>;
  onUpdateConfig: () => Promise<void>;
  onGetSnippet: () => Promise<string>;
}

const TABS = [
  { id: 'vanilla', label: 'HTML' },
  { id: 'react', label: 'React / Next.js' },
  { id: 'wordpress', label: 'WordPress' },
  { id: 'shopify', label: 'Shopify' },
  { id: 'webflow', label: 'Webflow' },
] as const;

export function Step6Embed({ agentId, widgetToken, primaryColor, onGenerateToken }: Props) {
  const [activeTab, setActiveTab] = useState('vanilla');
  const [copied, setCopied] = useState(false);
  const [previewActive, setPreviewActive] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const widgetRef = useRef<{ destroy?: () => void; unmount?: () => void } | null>(null);

  // Tear the preview widget down when leaving this step so it never lingers
  // on other onboarding screens.
  useEffect(() => () => {
    widgetRef.current?.destroy?.() ?? widgetRef.current?.unmount?.();
    widgetRef.current = null;
  }, []);

  const loadWidgetBundle = (): Promise<void> =>
    new Promise((resolve) => {
      if ((window as any).ChatWidget) return resolve();
      const script = document.createElement('script');
      script.src = WIDGET_SCRIPT_URL;
      script.onload = () => resolve();
      script.onerror = () => resolve(); // surfaced as a preview error below
      document.head.appendChild(script);
    });

  const startPreview = async () => {
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      // Tear down any widget that autoInit created when we loaded the bundle
      // script — without this, the page ends up with two chat windows.
      const stale = (window as any).__BurFlowWidgetInstance as
        { destroy?: () => void; unmount?: () => void } | undefined;
      stale?.destroy?.() ?? stale?.unmount?.();

      await loadWidgetBundle();
      const Ctor = (window as any).ChatWidget as { new (config: Record<string, unknown>): { mount: () => void } };
      if (!Ctor) throw new Error('Widget bundle failed to load — check that /widget/widget.js is reachable.');
      const token = widgetToken || (await onGenerateToken());
      const widget = new Ctor({
        widgetToken: token,
        apiUrl: WIDGET_API_URL,
        primaryColor,
        position: 'right',
      });
      widget.mount();
      widgetRef.current = widget as { destroy?: () => void; unmount?: () => void };
      (window as any).__BurFlowWidgetInstance = widget;
      setPreviewActive(true);
    } catch (err: any) {
      setPreviewError(err?.message || 'Preview failed to load');
    } finally {
      setPreviewLoading(false);
    }
  };

  const stopPreview = () => {
    widgetRef.current?.destroy?.() ?? widgetRef.current?.unmount?.();
    widgetRef.current = null;
    setPreviewActive(false);
  };

  const displaySnippet = buildWidgetSnippet(activeTab, { tenantId: agentId, primaryColor, position: 'right' });

  const handleCopy = async () => {
    await navigator.clipboard.writeText(displaySnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (!agentId || agentId.startsWith('local-')) {
    return (
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="max-w-2xl mx-auto py-4">
        <h2 className="text-2xl font-bold text-[var(--color-neutral-900)] mb-2">Embed Code</h2>
        <p className="text-sm text-[var(--color-neutral-500)] mb-8">First create your workspace to generate the embed code.</p>
        <div className="bg-[var(--color-warning-50)] border border-[var(--color-warning-100)] rounded-xl p-6 text-center">
          <p className="text-sm text-[var(--color-warning-700)]">Please complete the Workspace step first, then return here to get your embed code.</p>
        </div>
      </motion.div>
    );
  }

  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="max-w-2xl mx-auto py-4">
      <h2 className="text-2xl font-bold text-[var(--color-neutral-900)] mb-2">Install on Your Website</h2>
      <p className="text-sm text-[var(--color-neutral-500)] mb-8">Add the BurFlow widget to your website with a single snippet of code. Choose your platform below.</p>


      <>
          <div className="flex gap-1 mb-4 overflow-x-auto pb-1">
            {TABS.map(tab => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap transition-colors ${activeTab === tab.id ? 'bg-[var(--color-accent-600)] text-white' : 'bg-[var(--color-neutral-100)] text-[var(--color-neutral-600)] hover:bg-[var(--color-neutral-200)]'}`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="rounded-xl border border-[var(--color-neutral-200)] overflow-hidden bg-[#1a1a2e] mb-6">
            <div className="flex items-center justify-between px-4 py-2 bg-[#16162a] border-b border-[#2a2a4a]">
              <span className="text-xs text-[var(--color-neutral-400)]">{activeTab === 'vanilla' ? 'HTML' : activeTab === 'react' ? 'TSX' : 'Code'}</span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="secondary" onClick={handleCopy}>
                  {copied ? 'Copied!' : 'Copy'}
                </Button>
              </div>
            </div>
            <pre className="p-4 text-sm text-[#e4e4f0] overflow-x-auto"><code>{displaySnippet}</code></pre>
          </div>

          <div className="rounded-xl border border-[var(--color-neutral-200)] bg-white p-4 mb-6">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-semibold text-[var(--color-neutral-700)]">Live Preview</h4>
              {previewActive ? (
                <Button size="sm" variant="ghost" onClick={stopPreview}>Hide preview</Button>
              ) : (
                <Button size="sm" variant="secondary" onClick={startPreview} disabled={previewLoading}>
                  {previewLoading ? 'Loading…' : 'Show live preview'}
                </Button>
              )}
            </div>
            {previewActive && (
              <p className="text-xs text-[var(--color-neutral-500)]">
                The bubble at the bottom-right of this page is your live widget — it loads the real {agentId} tenant
                config. Open it to test questions against your knowledge base before installing.
              </p>
            )}
            {previewError && (
              <p className="mt-2 text-xs text-[var(--color-error-600)]">{previewError}</p>
            )}
          </div>

          <div className="bg-[var(--color-neutral-50)] rounded-xl p-4 border border-[var(--color-neutral-100)]">
            <h4 className="text-sm font-semibold text-[var(--color-neutral-700)] mb-2">Installation Instructions</h4>
            <ol className="space-y-2 text-xs text-[var(--color-neutral-500)] list-decimal list-inside">
              <li>Copy the code snippet above</li>
              <li>Paste it just before the closing <code className="text-[var(--color-accent-600)] bg-[var(--color-accent-50)] px-1 rounded">&lt;/body&gt;</code> tag on your website</li>
              <li>Save your changes and reload your website</li>
              <li>Return to the next step to verify the installation</li>
            </ol>
          </div>
      </>

    </motion.div>
  );
}
