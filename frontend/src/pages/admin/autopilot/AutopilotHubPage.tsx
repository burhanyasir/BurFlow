import { useCallback, useEffect, useState } from 'react';
import { AlarmClock, AlertTriangle, Bot, Check, Copy, Mail, Radio, RefreshCw, Sparkles, Timer, Users, X } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, StatCard, EmptyState } from '../../../components/dash/ui';
import { fetchWithAuth } from '../../../lib/api-client';

/**
 * Copilot + autopilot hub: SLA clock, team presence, multi-channel inbox
 * with copilot reply drafts, approval-gated follow-ups and scheduled ROI
 * reports. Drafts are never auto-sent; follow-ups need approval and
 * recorded consent; ROI money stays blank until real inputs are saved.
 */

interface Channel {
  id: string; label: string; status: string; configured: boolean; detail: string;
  conversations: number; waiting: number; breached: number; lastActivityAt: string | null;
}
interface InboxRow {
  conversationId: string; channel: string; status: string; waitingMinutes: number | null;
  visitorName: string | null; visitorEmail: string | null; preview: string | null; leadScore: number | null;
}
interface Draft { id: string; label: string; text: string; rationale: string }
interface Copilot { topic: string; nextBestAction: string; confidence: number; riskFlags: string[]; drafts: Draft[] }
interface QueuedItem {
  leadId: string; name: string | null; email: string | null; leadScore: number;
  consent: string; channel: string | null; draft: string | null;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithAuth(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

const statusTone: Record<string, string> = {
  breached: 'text-error-500', at_risk: 'text-warning-600', waiting: 'text-info-500',
  answered: 'text-success-500', live: 'text-success-500', needs_setup: 'text-warning-600',
};

export default function AutopilotHubPage() {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copilot, setCopilot] = useState<Copilot | null>(null);
  const [copilotFor, setCopilotFor] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [recipients, setRecipients] = useState('');
  const [cadence, setCadence] = useState('weekly');
  const [dealValue, setDealValue] = useState('');
  const [closeRate, setCloseRate] = useState('');
  const [monthlyCost, setMonthlyCost] = useState('');

  const load = useCallback(async () => {
    try {
      const overview = await api<any>('/api/autopilot/overview');
      setData(overview);
      setRecipients((overview.config.roi.recipients || []).join(', '));
      setCadence(overview.config.roi.cadence);
      setDealValue(overview.config.roi.avgDealValue ?? '');
      setCloseRate(overview.config.roi.closeRatePct ?? '');
      setMonthlyCost(overview.config.roi.monthlyCost ?? '');
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Failed to load the autopilot hub');
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Presence heartbeat: keeps this agent visible to the team while the
  // hub is open. The API marks agents offline when heartbeats stop.
  useEffect(() => {
    const beat = () => { api('/api/autopilot/presence', { method: 'POST', body: JSON.stringify({ status: 'available' }) }).catch(() => {}); };
    beat();
    const timer = setInterval(beat, 30_000);
    return () => clearInterval(timer);
  }, []);

  const act = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    setNotice(null);
    try {
      setNotice(await fn());
      await load();
    } catch (err: any) {
      setError(err?.message || 'Action failed');
    } finally {
      setBusy(null);
    }
  };

  const openCopilot = async (row: InboxRow) => {
    setCopilotFor(row.conversationId);
    setCopilot(null);
    try {
      setCopilot(await api<Copilot>(`/api/autopilot/copilot/${row.conversationId}`, {
        method: 'POST', body: JSON.stringify({ tone: 'friendly' }),
      }));
    } catch (err: any) {
      setError(err?.message || 'Could not draft replies');
    }
  };

  const saveConfig = (patch: any) => api('/api/autopilot/config', {
    method: 'PUT',
    body: JSON.stringify({ ...data.config, ...patch }),
  });

  if (!data && !error) {
    return (
      <DashboardLayout>
        <PageHead title="Copilot & Autopilot" sub="Loading SLA, channels and follow-ups…" />
        <div className="h-40 animate-pulse rounded-3xl border border-hairline bg-surface" />
      </DashboardLayout>
    );
  }

  // A failed load must not render as a healthy hub full of zeros.
  if (!data && error) {
    return (
      <DashboardLayout>
        <PageHead title="Copilot & Autopilot" sub="SLA, channels and follow-ups could not be loaded." />
        <EmptyState
          icon={<AlertTriangle className="size-6" />}
          title="Couldn't load the autopilot hub"
          body={`${error} Nothing here is shown as zero — retry to load the real SLA, channel and follow-up data.`}
          actions={<DashButton onClick={load}><RefreshCw className="size-4" /> Retry</DashButton>}
        />
      </DashboardLayout>
    );
  }

  const sla = data?.sla?.summary || {};
  const roi = data?.roi || {};
  const queued: QueuedItem[] = data?.followups?.queuedItems || [];

  return (
    <DashboardLayout>
      <PageHead
        title="Copilot & Autopilot"
        sub="One inbox across channels, an SLA clock, reply drafts for your team, approval-gated follow-ups and scheduled ROI reports."
        actions={<DashButton variant="ghost" onClick={load}>Refresh</DashButton>}
      />

      {error && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-error-500/40 bg-error-300/20 px-4 py-3 text-sm text-foreground">
          <span className="min-w-0 flex-1">{error}</span>
          <DashButton variant="ghost" onClick={load}><RefreshCw className="size-4" /> Retry</DashButton>
        </div>
      )}
      {notice && <div role="status" className="mb-4 rounded-2xl border border-success-500/40 bg-success-300/20 px-4 py-3 text-sm text-foreground">{notice}</div>}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard icon={<AlarmClock className="size-4" />} label="SLA breached" value={String(sla.breached ?? 0)} hint={`Target: first reply in ${data?.config?.sla?.firstResponseMinutes ?? 15} min`} />
        <StatCard icon={<Timer className="size-4" />} label="At risk / waiting" value={`${sla.atRisk ?? 0} / ${sla.waiting ?? 0}`} hint={`${sla.unassignedWaiting ?? 0} waiting unassigned`} />
        <StatCard icon={<Radio className="size-4" />} label="Avg first response" value={sla.avgFirstResponseMinutes == null ? '—' : `${sla.avgFirstResponseMinutes} min`} hint={sla.firstResponseWithinTargetPct == null ? 'No measured replies yet' : `${sla.firstResponseWithinTargetPct}% within target`} />
        <StatCard icon={<Users className="size-4" />} label="Team online" value={String((data?.presence || []).filter((p: any) => p.status !== 'offline').length)} hint="Live heartbeat presence" />
      </div>

      <Panel className="mt-6">
        <h2 className="text-lg font-bold tracking-tight">Channels</h2>
        <p className="mt-1 text-sm text-muted-foreground">Every channel feeds the same inbox and SLA clock. Unconfigured channels say so — nothing is simulated.</p>
        <div className="mt-4 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {(data?.channels || []).map((channel: Channel) => (
            <div key={channel.id} className="rounded-2xl border border-hairline p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">{channel.label}</h3>
                <span className={`text-xs font-semibold ${statusTone[channel.status] || ''}`}>{channel.status.replace('_', ' ')}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{channel.detail}</p>
              <p className="mt-2 text-xs text-muted-foreground">
                {channel.conversations} conversations · {channel.waiting} waiting · {channel.breached} breached
              </p>
            </div>
          ))}
        </div>
        {(data?.presence || []).length > 0 && (
          <p className="mt-4 text-sm text-muted-foreground">
            Team: {(data.presence as any[]).map((p) => `${p.name || p.agentId.slice(0, 8)} (${p.status})`).join(' · ')}
          </p>
        )}
      </Panel>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Panel>
          <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight"><Sparkles className="size-4" /> Unified inbox</h2>
          <p className="mt-1 text-sm text-muted-foreground">Worst SLA first. Open a thread to get copilot reply drafts — you review and send.</p>
          <div className="mt-4 space-y-2">
            {(data?.inbox || []).length === 0 && <p className="text-sm text-muted-foreground">No open conversations right now.</p>}
            {(data?.inbox || []).map((row: InboxRow) => (
              <button
                key={row.conversationId}
                type="button"
                aria-pressed={copilotFor === row.conversationId}
                aria-label={`Draft replies for ${row.visitorName || row.visitorEmail || 'visitor'} on ${row.channel}`}
                onClick={() => openCopilot(row)}
                className={`min-h-11 w-full rounded-2xl border p-3 text-left transition hover:border-foreground/25 ${copilotFor === row.conversationId ? 'border-primary bg-ember-soft' : 'border-hairline bg-surface'}`}
              >
                <span className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium">{row.visitorName || row.visitorEmail || 'Visitor'} · {row.channel}</span>
                  <span className={`text-xs font-semibold ${statusTone[row.status] || ''}`}>
                    {row.status.replace('_', ' ')}{row.waitingMinutes != null ? ` · ${row.waitingMinutes}m` : ''}
                  </span>
                </span>
                {row.preview && <span className="mt-1 block truncate text-xs text-muted-foreground">{row.preview}</span>}
              </button>
            ))}
          </div>
        </Panel>

        <Panel>
          <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight"><Bot className="size-4" /> Copilot drafts</h2>
          {!copilotFor && <p className="mt-2 text-sm text-muted-foreground">Pick a conversation from the inbox. Drafts never invent prices or promises, and nothing sends itself.</p>}
          {copilotFor && !copilot && <p className="mt-2 text-sm text-muted-foreground">Drafting…</p>}
          {copilot && (
            <div className="mt-3 space-y-3">
              <p className="text-sm"><span className="font-medium">Next best action:</span> {copilot.nextBestAction}</p>
              <p className="text-xs text-muted-foreground">Topic: {copilot.topic} · confidence {copilot.confidence}%</p>
              {copilot.riskFlags.map((flag) => (
                <p key={flag} className="rounded-xl border border-warning-500/40 bg-warning-300/15 px-3 py-2 text-xs text-foreground">{flag}</p>
              ))}
              {copilot.drafts.map((draft) => (
                <div key={draft.id} className="rounded-2xl border border-hairline p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">{draft.label}</h3>
                    <button
                      className="inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                      onClick={() => navigator.clipboard?.writeText(draft.text).then(() => setNotice('Draft copied — paste it in the inbox to send.')).catch(() => setError('Copy failed in this browser'))}
                    >
                      <Copy className="size-3" /> Copy
                    </button>
                  </div>
                  <p className="mt-1 text-sm">{draft.text}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{draft.rationale}</p>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <Panel className="mt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold tracking-tight">Follow-up autopilot</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Due follow-ups queue as drafts. Sending needs your approval and recorded consent; opted-out leads are always excluded.
            </p>
          </div>
          <div className="flex gap-2">
            <DashButton
              variant="ghost" disabled={busy !== null}
              onClick={() => act('toggle', async () => {
                await saveConfig({ followup: { ...data.config.followup, enabled: !data.config.followup.enabled, autoQueue: !data.config.followup.enabled } });
                return data.config.followup.enabled ? 'Follow-up autopilot paused.' : 'Follow-up autopilot on — due drafts will queue for approval.';
              })}
            >
              {busy === 'toggle' ? 'Updating…' : data?.config?.followup?.enabled ? 'Pause autopilot' : 'Enable autopilot'}
            </DashButton>
            <DashButton
              disabled={busy !== null}
              onClick={() => act('queue', async () => {
                const res = await api<any>('/api/autopilot/followups/run', { method: 'POST', body: JSON.stringify({ mode: 'queue' }) });
                return `${res.queued.length} follow-up draft(s) queued for approval. Nothing was sent.`;
              })}
            >
              {busy === 'queue' ? 'Queueing…' : 'Queue due follow-ups'}
            </DashButton>
          </div>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          {(data?.followups?.due || []).length} due now · {queued.length} awaiting approval · {data?.followups?.excludedCount ?? 0} excluded (opted out, disqualified, snoozed, or not due)
        </p>
        <div className="mt-3 space-y-2">
          {queued.map((item) => (
            <div key={item.leadId} className="rounded-2xl border border-hairline p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-medium">{item.name || item.email || 'Lead'} · {item.channel} · score {item.leadScore}</span>
                <span className="text-xs text-muted-foreground">consent: {item.consent.replace('_', ' ')}</span>
              </div>
              <p className="mt-1 whitespace-pre-line text-sm text-muted-foreground">{item.draft}</p>
              <div className="mt-2 flex gap-2">
                <DashButton
                  disabled={busy !== null}
                  onClick={() => act(item.leadId, async () => {
                    const res = await api<any>(`/api/autopilot/followups/${item.leadId}/approve`, { method: 'POST', body: '{}' });
                    return res.status === 'sent' ? 'Follow-up sent by email.' : 'Approved and ready — send it from the channel itself.';
                  })}
                >
                  <Check className="size-4" /> {busy === item.leadId ? 'Working…' : 'Approve'}
                </DashButton>
                <DashButton
                  variant="ghost" disabled={busy !== null}
                  onClick={() => act(item.leadId, async () => {
                    await api(`/api/autopilot/followups/${item.leadId}/reject`, { method: 'POST', body: '{}' });
                    return 'Draft rejected.';
                  })}
                >
                  <X className="size-4" /> Reject
                </DashButton>
              </div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel className="mt-6">
        <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight"><Mail className="size-4" /> Scheduled ROI reports</h2>
        <p className="mt-1 text-sm text-muted-foreground">{roi.note}</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{roi.conversations ?? 0}</p><p className="text-xs text-muted-foreground">Conversations ({roi.periodDays ?? 7}d)</p></div>
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{roi.leads ?? 0}</p><p className="text-xs text-muted-foreground">Leads</p></div>
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{roi.qualifiedLeads ?? 0}</p><p className="text-xs text-muted-foreground">Sales-qualified</p></div>
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{roi.bookingRequests ?? 0}</p><p className="text-xs text-muted-foreground">Booking requests</p></div>
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{roi.expectedRevenue == null ? '—' : `${roi.currency} ${roi.expectedRevenue.toLocaleString()}`}</p><p className="text-xs text-muted-foreground">Expected revenue</p></div>
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{roi.roiPct == null ? '—' : `${roi.roiPct}%`}</p><p className="text-xs text-muted-foreground">Estimated ROI</p></div>
        </div>

        <div className="mt-5 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          <label htmlFor="autopilot-roi-recipients" className="text-sm font-medium">Report recipients (comma separated)
            <input id="autopilot-roi-recipients" type="text" autoComplete="off" className="mt-1 min-h-11 w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-foreground" value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="owner@company.com" />
          </label>
          <label htmlFor="autopilot-roi-cadence" className="text-sm font-medium">Cadence
            <select id="autopilot-roi-cadence" className="mt-1 min-h-11 w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-foreground" value={cadence} onChange={(e) => setCadence(e.target.value)}>
              <option value="daily">Daily</option><option value="weekly">Weekly (Mon 08:00 UTC)</option><option value="monthly">Monthly (1st, 08:00 UTC)</option>
            </select>
          </label>
          <label htmlFor="autopilot-roi-deal-value" className="text-sm font-medium">Average deal value
            <input id="autopilot-roi-deal-value" className="mt-1 min-h-11 w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-foreground" inputMode="decimal" value={dealValue} onChange={(e) => setDealValue(e.target.value)} placeholder="e.g. 1200" />
          </label>
          <label htmlFor="autopilot-roi-close-rate" className="text-sm font-medium">Close rate %
            <input id="autopilot-roi-close-rate" className="mt-1 min-h-11 w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-foreground" inputMode="decimal" value={closeRate} onChange={(e) => setCloseRate(e.target.value)} placeholder="e.g. 25" />
          </label>
          <label htmlFor="autopilot-roi-monthly-cost" className="text-sm font-medium">Monthly cost
            <input id="autopilot-roi-monthly-cost" className="mt-1 min-h-11 w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-foreground" inputMode="decimal" value={monthlyCost} onChange={(e) => setMonthlyCost(e.target.value)} placeholder="e.g. 99" />
          </label>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Schedule: {data?.config?.roi?.enabled ? `on · next run ${data.config.roi.nextRunAt ? new Date(data.config.roi.nextRunAt).toLocaleString() : 'pending'}` : 'off'}
          {data?.config?.roi?.lastStatus ? ` · last: ${data.config.roi.lastStatus}` : ''}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <DashButton
            disabled={busy !== null}
            onClick={() => act('roi-save', async () => {
              await saveConfig({
                roi: {
                  ...data.config.roi, enabled: true, cadence,
                  recipients: recipients.split(',').map((r) => r.trim()).filter(Boolean),
                  avgDealValue: dealValue === '' ? null : Number(dealValue),
                  closeRatePct: closeRate === '' ? null : Number(closeRate),
                  monthlyCost: monthlyCost === '' ? null : Number(monthlyCost),
                },
              });
              return 'ROI schedule saved and enabled.';
            })}
          >
            {busy === 'roi-save' ? 'Saving…' : 'Save & enable schedule'}
          </DashButton>
          <DashButton
            variant="ghost" disabled={busy !== null}
            onClick={() => act('roi-send', async () => {
              const res = await api<any>('/api/autopilot/reports/run', { method: 'POST', body: '{}' });
              return `Report sent to ${res.recipients.join(', ')}.`;
            })}
          >
            {busy === 'roi-send' ? 'Sending…' : 'Send report now'}
          </DashButton>
          {data?.config?.roi?.enabled && (
            <DashButton
              variant="ghost" disabled={busy !== null}
              onClick={() => act('roi-off', async () => {
                await saveConfig({ roi: { ...data.config.roi, enabled: false } });
                return 'ROI schedule paused.';
              })}
            >
              Pause schedule
            </DashButton>
          )}
        </div>
      </Panel>

      {!data?.inbox?.length && !queued.length && (
        <div className="mt-6">
          <EmptyState
            icon={<Bot className="size-6" />}
            title="The hub fills up as conversations arrive"
            body="Website threads, SLA timers, copilot drafts and follow-up queues appear here from real tenant data. WhatsApp threads appear only for the single operator-configured WhatsApp tenant — WhatsApp is not self-serve per workspace."
          />
        </div>
      )}
    </DashboardLayout>
  );
}
