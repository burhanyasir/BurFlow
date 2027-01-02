import { useState } from 'react';
import { motion } from 'framer-motion';
import { Input } from '../../../../components/ui/Input';
import { Select } from '../../../../components/ui/Select';
import { INDUSTRIES } from '../onboarding-context';

interface Props {
  data: { name: string; website: string; industry: string; tenantId: string | null; slug: string | null };
  onChange: (field: string, value: string) => void;
  onCreateWorkspace: () => Promise<{ tenantId: string; slug: string }>;
}

export function Step2Workspace({ data, onChange, onCreateWorkspace }: Props) {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    if (!data.name.trim() || !data.website.trim()) return;
    setCreating(true);
    setError(null);
    try {
      await onCreateWorkspace();
    } catch (err: any) {
      setError(err.message || 'Failed to create workspace. Please try again.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="max-w-xl mx-auto py-4">
      <h2 className="text-2xl font-bold text-foreground mb-2">Tell BurFlow about your business</h2>
      <p className="text-sm text-muted-foreground mb-8">These details brief your autonomous AI sales agent — who you serve, what you offer, and the website it learns from.</p>

      <div className="space-y-5">
        <div>
          <Input
            label="Company Name *"
            placeholder="Acme Inc."
            value={data.name}
            onChange={e => onChange('name', e.target.value)}
          />
          <p className="text-xs text-muted-foreground mt-1">Your visitors will see this name on the BurFlow widget.</p>
        </div>

        <div>
          <Input
            label="Website URL *"
            placeholder="https://example.com"
            value={data.website}
            onChange={e => onChange('website', e.target.value)}
          />
          <p className="text-xs text-muted-foreground mt-1">This website becomes your sales agent's source of truth for what you offer, pricing, and qualification — carried into the next step automatically.</p>
        </div>

        <div>
          <Select
            label="Industry"
            options={INDUSTRIES.map(i => ({ value: i, label: i }))}
            placeholder="Select your industry"
            value={data.industry}
            onChange={e => onChange('industry', e.target.value)}
          />
          <p className="text-xs text-muted-foreground mt-1">We'll tune the sales playbook — qualification questions and handoff timing — to your industry.</p>
        </div>

        {error && (
          <div className="p-3 rounded-2xl bg-error-300/20 border border-error-500/30 text-sm text-error-500">
            {error}
          </div>
        )}

        {data.tenantId && (
          <div className="p-4 rounded-2xl bg-success-300/20 border border-success-500/30">
            <p className="text-sm font-medium text-success-500">Workspace ready</p>
            <p className="text-xs text-success-500 mt-1">Your workspace exists. Edits on this page save when you press Continue — then train your sales agent.</p>
          </div>
        )}

        <div className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
          <h4 className="text-sm font-semibold text-foreground mb-2">Why this matters</h4>
          <ul className="space-y-2 text-xs text-muted-foreground">
            <li className="flex items-start gap-2">
              <svg className="w-4 h-4 text-primary shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>
              This creates your workspace and gives the agent a clear identity.
            </li>
            <li className="flex items-start gap-2">
              <svg className="w-4 h-4 text-primary shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>
              The website URL becomes the primary sales-knowledge source for products, pricing, and buyer intent.
            </li>
            <li className="flex items-start gap-2">
              <svg className="w-4 h-4 text-primary shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>
              You can update or expand this later as your offer evolves.
            </li>
          </ul>
        </div>
      </div>

      {!data.tenantId && (
        <div className="mt-6">
          <button
            onClick={handleCreate}
            disabled={creating || !data.name.trim() || !data.website.trim()}
            className="min-h-11 w-full rounded-full bg-primary px-4 py-3 font-semibold text-primary-foreground shadow-soft transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {creating ? 'Creating Workspace…' : 'Create Workspace'}
          </button>
        </div>
      )}
    </motion.div>
  );
}
