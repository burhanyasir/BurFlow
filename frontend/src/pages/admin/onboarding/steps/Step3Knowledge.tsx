import { useState, useRef, useEffect } from 'react';
import { motion } from 'framer-motion';
import { Input } from '../../../../components/ui/Input';
import { Textarea } from '../../../../components/ui/Textarea';
import { Button } from '../../../../components/ui/Button';
import { Progress } from '../../../../components/ui/Progress';
import type { KnowledgeFile } from '../onboarding-context';
import { UploadCloud } from 'lucide-react';

interface Props {
  data: { files: KnowledgeFile[]; websites: string[]; faqs: string; uploaded: boolean; knowledgeBaseId: string | null };
  /** Carried over from the workspace step — never ask for it twice. */
  workspaceWebsite?: string;
  workspaceIndustry?: string;
  onRemoveFile: (name: string) => void;
  onAddWebsite: (url: string) => void;
  onRemoveWebsite: (url: string) => void;
  onUpdateFaqs: (faqs: string) => void;
  onUploadFile: (file: File) => Promise<void>;
  onSubmitFaqs: () => Promise<void>;
  onCrawlWebsites: (onProgress?: (pages: number, remaining: number, maxPages: number) => void) => Promise<Array<{ url: string; pagesCrawled: number; warning?: string | null }>>;
}

export function Step3Knowledge({
  data, workspaceWebsite, workspaceIndustry, onRemoveFile,
  onAddWebsite, onRemoveWebsite, onUpdateFaqs,
  onUploadFile, onSubmitFaqs, onCrawlWebsites,
}: Props) {
  const [websiteInput, setWebsiteInput] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [crawling, setCrawling] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [crawlSuccess, setCrawlSuccess] = useState<string | null>(null);
  const [crawlProgress, setCrawlProgress] = useState<{ pages: number; remaining: number; maxPages: number } | null>(null);
  const [faqError, setFaqError] = useState<string | null>(null);

  // Legacy saved state may reach this step without the carry-over applied;
  // seed the workspace website as the first knowledge source exactly once.
  useEffect(() => {
    const carried = (workspaceWebsite || '').trim();
    if (!carried) return;
    const normalized = /^https?:\/\//i.test(carried) ? carried : `https://${carried}`;
    if (!data.websites.includes(normalized)) onAddWebsite(normalized);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceWebsite]);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    for (let i = 0; i < files.length; i++) {
      await onUploadFile(files[i]);
    }
    setUploading(false);
  };

  const handleAddWebsite = () => {
    const url = websiteInput.trim();
    if (!url) return;
    try {
      new URL(url);
    } catch {
      setScanError('Please enter a valid URL (e.g., https://example.com)');
      return;
    }
    if (!data.websites.includes(url)) {
      onAddWebsite(url);
      setWebsiteInput('');
      setScanError(null);
    }
  };

  const handleSubmitFaqs = async () => {
    if (!data.faqs.trim()) return;
    setSubmitting(true);
    setFaqError(null);
    try {
      await onSubmitFaqs();
    } catch (err: any) {
      setFaqError(err?.message || 'Failed to save FAQs. Please try again.');
    }
    setSubmitting(false);
  };

  const handleCrawlWebsites = async () => {
    if (data.websites.length === 0) return;
    setCrawling(true);
    setScanError(null);
    setCrawlSuccess(null);
    setCrawlProgress(null);
    try {
      const results = await onCrawlWebsites((pages, remaining, maxPages) => {
        setCrawlProgress({ pages, remaining, maxPages });
      });
      setCrawlProgress(null);
      const totalPages = results.reduce((sum, r) => sum + r.pagesCrawled, 0);
      const warnings = results.filter(r => r.warning).map(r => r.warning);
      if (totalPages > 0) {
        setCrawlSuccess(`Imported ${totalPages} page(s) from ${results.length} website(s). Your digital sales employee now has real knowledge of what you offer and your pricing to sell from.`);
      } else if (warnings.length > 0) {
        setScanError(`No readable content was imported: ${warnings[0]}. Nothing was learned from this site yet — add documents or FAQs, or check the URL and import again.`);
      } else {
        setScanError('The import finished without reading any pages, so nothing was learned from this site yet. Check the URL is public and import again, or add documents/FAQs instead.');
      }
    } catch (error: any) {
      console.error('Website crawl failed:', error);
      const msg = error?.message || 'Website scan failed. Please try again or contact support if the issue persists.';
      setScanError(msg);
    } finally {
      setCrawling(false);
      setCrawlProgress(null);
    }
  };

  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="max-w-xl mx-auto py-4">
      <h2 className="text-2xl font-bold text-foreground mb-2">Train your sales agent on your website</h2>
      <p className="text-sm text-muted-foreground mb-8">Your website is the foundation your agent learns from — what you offer, pricing, proof. Import it first, then layer documents only where you want deeper answers.</p>
      {(workspaceWebsite || workspaceIndustry) && (
        <div className="mb-8 rounded-2xl border border-hairline bg-ember-soft p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">Carried over from your workspace</p>
          <p className="mt-1 text-sm text-foreground">
            {workspaceWebsite && <span className="font-medium">{workspaceWebsite}</span>}
            {workspaceWebsite && workspaceIndustry && <span> · </span>}
            {workspaceIndustry && <span>{workspaceIndustry}</span>}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Already added below as the first knowledge source — import it to start training, no re-typing needed.</p>
        </div>
      )}

      <div className="space-y-8">
        <div>
          <h3 className="text-sm font-semibold text-foreground mb-3">Primary website — sales knowledge source</h3>
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Input label="Website URL" type="url" placeholder="https://example.com/page" value={websiteInput} onChange={e => setWebsiteInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleAddWebsite(); }} />
            </div>
            <Button size="sm" onClick={handleAddWebsite} disabled={!websiteInput.trim()}>Add</Button>
          </div>
          {data.websites.length > 0 && (
            <div className="mt-3 space-y-1">
              {data.websites.map((url) => (
                <div key={url} className="flex items-center justify-between text-sm py-1.5">
                  <span className="text-foreground truncate">{url}</span>
                  <button onClick={() => onRemoveWebsite(url)} className="ms-2 inline-flex min-h-11 shrink-0 items-center rounded-full px-2 text-xs font-medium text-muted-foreground hover:text-error-500">Remove</button>
                </div>
              ))}
              <Button size="sm" variant="secondary" onClick={handleCrawlWebsites} disabled={crawling} className="mt-2">
                {crawling ? 'Importing…' : 'Import Websites Now'}
              </Button>
              {crawling && crawlProgress && (
                <div className="mt-3 space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-primary font-medium">
                      {crawlProgress.pages} pages read so far (up to {crawlProgress.maxPages})…
                    </span>
                    <span className="text-muted-foreground text-xs">{crawlProgress.remaining} in queue</span>
                  </div>
                  <Progress value={-1} size="sm" label="Scanning pages and building your knowledge base" />
                  <p className="text-xs text-muted-foreground">Scanning pages and building your knowledge base. This may take a minute.</p>
                </div>
              )}
              {crawling && !crawlProgress && (
                <div className="mt-3">
                  <p className="text-sm text-primary font-medium">Starting website scan…</p>
                  <p className="text-xs text-muted-foreground mt-1">Checking robots.txt and sitemap.</p>
                </div>
              )}
            </div>
          )}
          {scanError && (
            <div role="alert" className="mt-3 p-3 rounded-2xl bg-error-300/20 border border-error-500/30 text-sm text-error-500">
              {scanError}
            </div>
          )}
          {crawlSuccess && (
            <div role="status" className="mt-3 p-3 rounded-2xl bg-success-300/20 border border-success-500/30 text-sm text-success-500">
              {crawlSuccess}
            </div>
          )}
          <p className="text-xs text-muted-foreground mt-1">This is the fastest way to arm your autonomous sales agent with your products, services, pricing, and buyer answers.</p>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-foreground mb-3">Supporting documents (optional)</h3>
          <button
            type="button"
            aria-label="Upload supporting documents (PDF, DOCX, TXT or Markdown). You can also drag and drop files here."
            className={`w-full rounded-2xl border-2 border-dashed p-8 text-center transition-colors ${dragOver ? 'border-primary bg-ember-soft' : 'border-hairline bg-surface hover:border-foreground/25'}`}
            onDragOver={e => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={e => { e.preventDefault(); setDragOver(false); handleFiles(e.dataTransfer.files); }}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadCloud aria-hidden="true" className="mx-auto mb-3 size-8 text-muted-foreground" />
            <span className="mb-1 block text-sm font-medium text-foreground">Optional: add supporting documents</span>
            <span className="block text-xs text-muted-foreground">Tap to choose files, or drag and drop. Helpful for pricing sheets, service notes, or extra FAQ context (PDF, DOCX, TXT, Markdown)</span>
          </button>
          <input ref={fileInputRef} type="file" multiple accept=".pdf,.docx,.txt,.md,.markdown" className="hidden" aria-hidden="true" tabIndex={-1} onChange={e => handleFiles(e.target.files)} />

          {data.files.length > 0 && (
            <div className="mt-4 space-y-2">
              {data.files.map((f) => (
                <div key={f.id || f.name} className="flex items-center justify-between p-3 rounded-2xl bg-surface-2 border border-hairline">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className={`w-2 h-2 rounded-full shrink-0 ${f.status === 'error' ? 'bg-error-500' : f.status === 'ready' ? 'bg-success-500' : 'bg-primary'}`} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-foreground truncate">{f.name}</p>
                      <p className="text-xs text-muted-foreground">{(f.size / 1024).toFixed(0)} KB</p>
                    </div>
                    {f.status === 'uploading' && (
                      <div className="w-20">
                        <Progress value={f.progress} size="sm" label={`Uploading \u2068${f.name}\u2069`} />
                      </div>
                    )}
                    {f.status === 'error' && (
                      <span className="text-xs text-error-500">{f.error || 'Failed'}</span>
                    )}
                  </div>
                  {(f.status === 'pending' || f.status === 'error') && (
                    <button onClick={() => onRemoveFile(f.name)} className="ms-2 inline-flex min-h-11 shrink-0 items-center rounded-full px-2 text-xs font-medium text-muted-foreground hover:text-error-500">Remove</button>
                  )}
                </div>
              ))}
            </div>
          )}

          {uploading && (
            <div className="mt-3">
              <Progress value={-1} size="sm" label="Uploading documents" />
            </div>
          )}
        </div>

        <div>
          <h3 className="text-sm font-semibold text-foreground mb-3">Optional FAQs</h3>
          <Textarea
            label="FAQs"
            placeholder="Q: What are your business hours?\nA: We're open Mon-Fri 9am-5pm EST.\n\nQ: Do you offer refunds?\nA: Yes, we offer a 30-day money-back guarantee."
            rows={6}
            value={data.faqs}
            onChange={e => onUpdateFaqs(e.target.value)}
          />
          <div className="flex items-center justify-between mt-2">
            <p className="text-xs text-muted-foreground">One Q&A pair per paragraph. Format: Q: ... A: ...</p>
            <Button size="sm" variant="secondary" onClick={handleSubmitFaqs} disabled={submitting || !data.faqs.trim()}>
              {submitting ? 'Saving…' : 'Save FAQs'}
            </Button>
          </div>
          {faqError && (
            <div role="alert" className="mt-2 p-3 rounded-2xl bg-error-300/20 border border-error-500/30 text-sm text-error-500">
              {faqError}
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
}
