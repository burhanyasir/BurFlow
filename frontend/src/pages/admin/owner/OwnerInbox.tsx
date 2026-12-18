import { useState, useEffect, useCallback } from 'react';
import { cn } from '../../../utils/cn';
import { API_BASE } from '../../../lib/api-client';
import {
  Inbox, MessageSquare, CreditCard, Send, CheckCircle, XCircle,
  Mail, Loader2, ArrowLeft, AlertTriangle, RefreshCw,
} from 'lucide-react';

type InboxTab = 'tickets' | 'conversations' | 'payments';

interface SupportTicket {
  id: string; tenant_id: string | null; user_email: string; user_name: string;
  subject: string; source: string; status: string; created_at: string; updated_at: string;
}

interface SupportMessage {
  id: string; ticket_id: string; sender_type: string; sender_email: string;
  content: string; attachment_url: string | null; created_at: string;
}

interface AgentConversation {
  id: string; session_id: string; tenant_id: string; tenant_name: string;
  started_at: string; message_count: number; status: string;
  last_message: string; last_message_at: string;
}

interface ChatMessage {
  id: string; role: string; content: string; sender: string | null; created_at: string;
}

interface PaymentConfirmation {
  id: string; tenant_id: string; user_email: string; requested_plan: string;
  billing_period: string; amount: string; currency: string; wallet_account: string;
  screenshot_url: string | null; status: string; owner_notes: string;
  created_at: string; updated_at: string;
}

function ownerFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem('owner_token');
  return fetch(`${API_BASE}/support${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init?.headers },
  }).then(async (res) => {
    if (!res.ok) { const body = await res.json().catch(() => ({})); throw new Error(body.error || `Failed (${res.status})`); }
    return res.json();
  });
}

export default function OwnerInbox() {
  const [tab, setTab] = useState<InboxTab>('tickets');
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [chatConvs, setChatConvs] = useState<AgentConversation[]>([]);
  const [payments, setPayments] = useState<PaymentConfirmation[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedTicket, setSelectedTicket] = useState<SupportTicket | null>(null);
  const [ticketMessages, setTicketMessages] = useState<SupportMessage[]>([]);
  const [newMessage, setNewMessage] = useState('');
  const [sending, setSending] = useState(false);

  const [selectedConv, setSelectedConv] = useState<AgentConversation | null>(null);
  const [convMessages, setConvMessages] = useState<ChatMessage[]>([]);
  const [convReply, setConvReply] = useState('');
  const [sendingConvReply, setSendingConvReply] = useState(false);

  const [selectedPayment, setSelectedPayment] = useState<PaymentConfirmation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<'approve' | 'reject' | 'close' | null>(null);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    const [ticketsRes, chatRes, paymentsRes] = await Promise.allSettled([
      ownerFetch<{ tickets: SupportTicket[] }>('/tickets'),
      ownerFetch<{ conversations: AgentConversation[] }>('/agent-conversations?limit=50'),
      ownerFetch<{ payments: PaymentConfirmation[] }>('/payments'),
    ]);
    if (ticketsRes.status === 'fulfilled') setTickets(ticketsRes.value.tickets || []);
    if (chatRes.status === 'fulfilled') setChatConvs(chatRes.value.conversations || []);
    if (paymentsRes.status === 'fulfilled') setPayments(paymentsRes.value.payments || []);
    // Surface partial failures instead of silently showing empty lists.
    const failed = [
      ticketsRes.status === 'rejected' ? 'support tickets' : null,
      chatRes.status === 'rejected' ? 'sales agent conversations' : null,
      paymentsRes.status === 'rejected' ? 'payments' : null,
    ].filter(Boolean);
    setError(failed.length ? `Could not load ${failed.join(', ')}. Lists shown may be incomplete — retry before acting.` : null);
    setLoading(false);
  }, []);

  useEffect(() => { loadInbox(); }, [loadInbox]);

  const openTicket = async (ticket: SupportTicket) => {
    setSelectedTicket(ticket);
    setSelectedConv(null);
    setSelectedPayment(null);
    setTicketMessages([]);
    try {
      const res = await ownerFetch<{ messages: SupportMessage[] }>(`/tickets/${ticket.id}`);
      setTicketMessages(res.messages || []);
    } catch (err: any) {
      setError(err?.message || 'Could not load this ticket thread. Retry before replying.');
    }
  };

  const sendMessage = async () => {
    if (!selectedTicket || !newMessage.trim()) return;
    setSending(true);
    try {
      await ownerFetch(`/tickets/${selectedTicket.id}/messages`, {
        method: 'POST', body: JSON.stringify({ content: newMessage.trim() }),
      });
      setNewMessage('');
      const res = await ownerFetch<{ messages: SupportMessage[] }>(`/tickets/${selectedTicket.id}`);
      setTicketMessages(res.messages || []);
      await loadInbox();
    } catch (err: any) { setError(err?.message || 'Reply was not sent — your draft is kept below.'); } finally { setSending(false); }
  };

  const closeTicket = async (ticket: SupportTicket) => {
    if (!window.confirm(`Close the support ticket "${ticket.subject}" from ${ticket.user_email}?`)) return;
    setActionBusy('close');
    try {
      await ownerFetch(`/tickets/${ticket.id}/close`, { method: 'POST' });
      await loadInbox();
      if (selectedTicket?.id === ticket.id) setSelectedTicket(null);
    } catch (err: any) {
      setError(err?.message || 'Could not close this ticket.');
    } finally { setActionBusy(null); }
  };

  const openConversation = async (conv: AgentConversation) => {
    setSelectedConv(conv);
    setSelectedTicket(null);
    setSelectedPayment(null);
    setConvMessages([]);
    try {
      const res = await ownerFetch<{ messages: ChatMessage[] }>(`/agent-conversations/${conv.id}/messages`);
      setConvMessages(res.messages || []);
    } catch (err: any) {
      setError(err?.message || 'Could not load this conversation. Retry before replying.');
    }
  };

  const sendConvReply = async () => {
    if (!selectedConv || !convReply.trim()) return;
    setSendingConvReply(true);
    try {
      await ownerFetch(`/agent-conversations/${selectedConv.id}/reply`, {
        method: 'POST', body: JSON.stringify({ content: convReply.trim() }),
      });
      setConvReply('');
      const res = await ownerFetch<{ messages: ChatMessage[] }>(`/agent-conversations/${selectedConv.id}/messages`);
      setConvMessages(res.messages || []);
    } catch (err: any) { setError(err?.message || 'Reply was not sent — your draft is kept below.'); } finally { setSendingConvReply(false); }
  };

  const approvePayment = async (payment: PaymentConfirmation) => {
    if (!window.confirm(`Approve ${payment.amount} ${payment.currency} from ${payment.user_email} and activate the ${payment.requested_plan} plan?`)) return;
    setActionBusy('approve');
    try {
      await ownerFetch(`/payments/${payment.id}/approve`, { method: 'POST', body: JSON.stringify({ notes: 'Approved via inbox' }) });
      await loadInbox();
      setSelectedPayment(null);
    } catch (err: any) {
      setError(err?.message || 'Approval failed — the payment is still pending. Check before retrying.');
    } finally { setActionBusy(null); }
  };

  const rejectPayment = async (payment: PaymentConfirmation) => {
    if (!window.confirm(`Reject the ${payment.amount} ${payment.currency} ${payment.requested_plan} payment from ${payment.user_email}? The plan will not be activated.`)) return;
    setActionBusy('reject');
    try {
      await ownerFetch(`/payments/${payment.id}/reject`, { method: 'POST', body: JSON.stringify({ reason: 'Rejected' }) });
      await loadInbox();
      setSelectedPayment(null);
    } catch (err: any) {
      setError(err?.message || 'Rejection failed — the payment is still pending.');
    } finally { setActionBusy(null); }
  };

  const fmtDate = (d: string | null) => d ? new Date(d).toLocaleString() : '—';
  const openTickets = tickets.filter(t => t.status === 'open').length;
  const pendingPayments = payments.filter(p => p.status === 'pending').length;
  const hasSelection = !!(selectedTicket || selectedConv || selectedPayment);
  const clearSelection = () => { setSelectedTicket(null); setSelectedConv(null); setSelectedPayment(null); };
  const backButton = (
    <button type="button" onClick={clearSelection} className="mb-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground md:hidden">
      <ArrowLeft className="size-4" /> Back to inbox
    </button>
  );

  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col overflow-hidden rounded-2xl border border-hairline bg-surface">
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 border-b border-error-500/30 bg-error-300/20 px-4 py-3">
          <AlertTriangle className="size-5 shrink-0 text-error-500" />
          <p className="min-w-0 flex-1 text-sm text-foreground">{error}</p>
          <button type="button" onClick={loadInbox} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold">
            <RefreshCw className="size-4" /> Retry
          </button>
          <button type="button" onClick={() => setError(null)} className="min-h-11 rounded-full px-3 text-sm font-medium text-muted-foreground hover:text-foreground">Dismiss</button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Sidebar / list: full width on mobile until an item is opened */}
      <div className={cn('shrink-0 overflow-y-auto border-hairline md:w-72 md:border-r', hasSelection ? 'hidden md:block' : 'w-full')}>
        <div className="p-4">
          <h2 className="font-display text-sm font-bold tracking-tight mb-3 flex items-center gap-2">
            <Inbox className="size-4 text-warning-300" /> Inbox
          </h2>
          <div className="space-y-1">
            {([
              { key: 'tickets' as InboxTab, label: 'Support Tickets', icon: <MessageSquare className="size-3.5" />, badge: openTickets },
              { key: 'conversations' as InboxTab, label: 'Sales Agent Conversations', icon: <Mail className="size-3.5" />, badge: null },
              { key: 'payments' as InboxTab, label: 'Payments', icon: <CreditCard className="size-3.5" />, badge: pendingPayments },
            ]).map(item => (
              <button
                key={item.key}
                aria-pressed={tab === item.key}
                onClick={() => { setTab(item.key); clearSelection(); }}
                className={cn(
                  'flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition',
                   tab === item.key ? 'bg-surface-2 text-foreground' : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground',
                )}
              >
                {item.icon}
                <span className="flex-1 text-left">{item.label}</span>
                {item.badge !== null && item.badge > 0 && (
                  <span className="rounded-full bg-warning-300/20 px-1.5 py-0.5 text-xs font-bold text-warning-300">{item.badge}</span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* List */}
        <div className="border-t border-hairline">
          {loading ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>
          ) : tab === 'tickets' ? (
            tickets.length === 0 ? <p className="p-4 text-xs text-muted-foreground text-center">No tickets</p> :
            tickets.map(t => (
              <button key={t.id} aria-current={selectedTicket?.id === t.id || undefined} onClick={() => openTicket(t)} className={cn('w-full border-b border-hairline px-4 py-3 text-left transition hover:bg-surface-2', selectedTicket?.id === t.id && 'bg-surface-2')}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium min-w-0 flex-1 truncate">{t.user_email}</span>
                  <span className={cn('rounded-full px-1.5 py-0.5 text-xs font-bold uppercase', t.status === 'open' ? 'bg-warning-300/20 text-warning-300' : t.status === 'replied' ? 'bg-info-300/20 text-info-300' : 'bg-surface-2 text-muted-foreground')}>{t.status}</span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5 truncate">{t.subject}</p>
                <p className="text-xs text-muted-foreground/60 mt-0.5">{fmtDate(t.updated_at)}</p>
              </button>
            ))
          ) : tab === 'conversations' ? (
            chatConvs.length === 0 ? <p className="p-4 text-xs text-muted-foreground text-center">No conversations</p> :
            chatConvs.map(c => (
              <button key={c.id} aria-current={selectedConv?.id === c.id || undefined} onClick={() => openConversation(c)} className={cn('w-full border-b border-hairline px-4 py-3 text-left transition hover:bg-surface-2', selectedConv?.id === c.id && 'bg-surface-2')}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium min-w-0 flex-1 truncate">{c.tenant_name || c.session_id.slice(0, 8)}</span>
                  <span className="text-xs text-muted-foreground">{c.message_count} msgs</span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5 truncate">{c.last_message || 'No messages yet'}</p>
                <p className="text-xs text-muted-foreground/60 mt-0.5">{fmtDate(c.last_message_at)}</p>
              </button>
            ))
          ) : (
            payments.length === 0 ? <p className="p-4 text-xs text-muted-foreground text-center">No payments</p> :
            payments.map(p => (
              <button key={p.id} aria-current={selectedPayment?.id === p.id || undefined} onClick={() => { setSelectedPayment(p); setSelectedTicket(null); setSelectedConv(null); }} className={cn('w-full border-b border-hairline px-4 py-3 text-left transition hover:bg-surface-2', selectedPayment?.id === p.id && 'bg-surface-2')}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium min-w-0 flex-1 truncate">{p.user_email}</span>
                  <span className={cn('rounded-full px-1.5 py-0.5 text-xs font-bold uppercase', p.status === 'pending' ? 'bg-warning-300/20 text-warning-300' : p.status === 'approved' ? 'bg-success-300/20 text-success-300' : 'bg-error-300/20 text-error-300')}>{p.status}</span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5 capitalize">{p.requested_plan} plan &middot; {p.amount} {p.currency}</p>
                <p className="text-xs text-muted-foreground/60 mt-0.5">{fmtDate(p.created_at)}</p>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Detail: hidden on mobile until an item is opened */}
      <div className={cn('min-w-0 flex-1 overflow-y-auto', hasSelection ? 'block' : 'hidden md:block')}>
        {!selectedTicket && !selectedConv && !selectedPayment ? (
          <div className="flex h-full items-center justify-center">
            <div className="text-center">
              <Inbox className="mx-auto mb-3 size-8 text-muted-foreground/40" />
              <p className="text-sm text-muted-foreground">Select a conversation from the sidebar</p>
              <p className="mt-1 text-xs text-muted-foreground/60">
                {tab === 'tickets' && 'View support tickets from dashboard users'}
                {tab === 'conversations' && 'Read sales agent conversations from the landing page'}
                {tab === 'payments' && 'Review payment confirmations and activate plans'}
              </p>
            </div>
          </div>
        ) : selectedPayment ? (
          <div className="flex h-full flex-col">
            <div className="border-b border-hairline px-4 py-4 sm:px-6">
              {backButton}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="break-words text-base font-bold">Payment from {selectedPayment.user_email}</h3>
                  <p className="text-xs text-muted-foreground">{selectedPayment.requested_plan} plan &middot; {selectedPayment.amount} {selectedPayment.currency} &middot; {['year', 'yearly', 'annual'].includes(selectedPayment.billing_period) ? 'yearly' : 'monthly'}</p>
                </div>
                <span className={cn('rounded-full px-2.5 py-1 text-xs font-bold uppercase', selectedPayment.status === 'pending' ? 'bg-warning-300/20 text-warning-300' : selectedPayment.status === 'approved' ? 'bg-success-300/20 text-success-300' : 'bg-error-300/20 text-error-300')}>{selectedPayment.status}</span>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-6 space-y-6 sm:px-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-hairline bg-surface-2 p-4 space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Bank Account</p>
                  <p className="break-all font-mono text-lg font-bold">{selectedPayment.wallet_account}</p>
                </div>
                <div className="rounded-xl border border-hairline bg-surface-2 p-4 space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Submitted</p>
                  <p className="text-sm">{fmtDate(selectedPayment.created_at)}</p>
                </div>
              </div>

              {selectedPayment.screenshot_url ? (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Payment Screenshot</p>
                  <div className="rounded-xl border border-hairline overflow-hidden">
                    <img src={selectedPayment.screenshot_url} alt="Payment screenshot" className="w-full max-h-[500px] object-contain bg-black/20" />
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-hairline bg-surface-2 p-6 text-center">
                  <p className="text-sm text-muted-foreground">No screenshot uploaded</p>
                  <p className="text-xs text-muted-foreground/60 mt-1">The user hasn't uploaded a payment screenshot yet.</p>
                </div>
              )}

              {selectedPayment.status === 'pending' && (
                <div className="flex flex-wrap gap-3">
                  <button type="button" onClick={() => approvePayment(selectedPayment)} disabled={actionBusy !== null} aria-busy={actionBusy === 'approve'} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-success-300/25 px-5 py-2.5 text-sm font-semibold text-success-500 transition hover:bg-success-300/40 disabled:cursor-not-allowed disabled:opacity-60">
                    {actionBusy === 'approve' ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle className="size-4" />}
                    {actionBusy === 'approve' ? 'Approving…' : 'Approve & Activate Plan'}
                  </button>
                  <button type="button" onClick={() => rejectPayment(selectedPayment)} disabled={actionBusy !== null} aria-busy={actionBusy === 'reject'} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-error-300/25 px-5 py-2.5 text-sm font-semibold text-error-500 transition hover:bg-error-300/40 disabled:cursor-not-allowed disabled:opacity-60">
                    {actionBusy === 'reject' ? <Loader2 className="size-4 animate-spin" /> : <XCircle className="size-4" />}
                    {actionBusy === 'reject' ? 'Rejecting…' : 'Reject'}
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : selectedTicket ? (
          <div className="flex h-full flex-col">
            <div className="border-b border-hairline px-4 py-4 sm:px-6">
              {backButton}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="break-words text-base font-bold">{selectedTicket.subject}</h3>
                  <p className="text-xs text-muted-foreground">{selectedTicket.user_email} &middot; {fmtDate(selectedTicket.created_at)}</p>
                </div>
                <div className="flex gap-2">
                  <a href={`mailto:${selectedTicket.user_email}`} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-hairline bg-surface-2 px-3 py-1.5 text-sm text-muted-foreground transition hover:bg-surface">
                    <Mail className="size-4" /> Email
                  </a>
                  <button type="button" onClick={() => closeTicket(selectedTicket)} disabled={actionBusy !== null} aria-busy={actionBusy === 'close'} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-hairline bg-surface-2 px-3 py-1.5 text-sm text-muted-foreground transition hover:bg-surface disabled:cursor-not-allowed disabled:opacity-60">
                    {actionBusy === 'close' ? <Loader2 className="size-4 animate-spin" /> : <XCircle className="size-4" />}
                    {actionBusy === 'close' ? 'Closing…' : 'Close'}
                  </button>
                </div>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3 sm:px-6">
              {ticketMessages.map(m => (
                <div key={m.id} className={cn('max-w-[92%] sm:max-w-[80%] rounded-2xl px-4 py-3', m.sender_type === 'owner' ? 'ml-auto bg-primary/10 border border-primary/20' : 'bg-surface-2 border border-hairline')}>
                  <p className="text-xs font-medium mb-1">{m.sender_type === 'owner' ? 'You' : m.sender_email}</p>
                  <p className="text-sm whitespace-pre-wrap">{m.content}</p>
                  <p className="text-xs text-muted-foreground/60 mt-1">{fmtDate(m.created_at)}</p>
                </div>
              ))}
            </div>
            <div className="border-t border-hairline px-4 py-3 sm:px-6">
              <label htmlFor="owner-ticket-reply" className="mb-1.5 block text-sm font-medium text-foreground">Reply to {selectedTicket.user_email}</label>
              <div className="flex items-end gap-2">
                <textarea
                  id="owner-ticket-reply"
                  rows={2}
                  value={newMessage}
                  onChange={e => setNewMessage(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } }}
                  placeholder="Type a reply… (Enter to send, Shift+Enter for a new line)"
                  className="min-w-0 flex-1 resize-y rounded-xl border border-hairline bg-surface-2 px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                />
                <button type="button" onClick={sendMessage} disabled={sending || !newMessage.trim()} aria-busy={sending} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:opacity-50">
                  {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} {sending ? 'Sending…' : 'Send'}
                </button>
              </div>
            </div>
          </div>
        ) : selectedConv ? (
          <div className="flex h-full flex-col">
            <div className="border-b border-hairline px-4 py-4 sm:px-6">
              {backButton}
              <h3 className="break-words text-base font-bold">{selectedConv.tenant_name || 'Sales Agent'}</h3>
              <p className="text-xs text-muted-foreground">Session: {selectedConv.session_id.slice(0, 12)}... &middot; {selectedConv.message_count} messages</p>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3 sm:px-6">
              {convMessages.map(m => (
                <div key={m.id} className={cn('max-w-[92%] sm:max-w-[80%] rounded-2xl px-4 py-3', m.role === 'user' ? 'bg-surface-2 border border-hairline' : m.sender === 'agent' ? 'ml-auto bg-warning-300/10 border border-warning-300/20' : 'ml-auto bg-primary/10 border border-primary/20')}>
                  <p className="text-xs font-medium mb-1">{m.role === 'user' ? 'Visitor' : m.sender === 'agent' ? 'Agent (Human)' : 'Sales Agent'}</p>
                  <p className="text-sm whitespace-pre-wrap">{m.content}</p>
                  <p className="text-xs text-muted-foreground/60 mt-1">{fmtDate(m.created_at)}</p>
                </div>
              ))}
            </div>
            <div className="border-t border-hairline px-4 py-3 sm:px-6">
              <label htmlFor="owner-conv-reply" className="mb-1.5 block text-sm font-medium text-foreground">Reply as human agent</label>
              <div className="flex items-end gap-2">
                <textarea
                  id="owner-conv-reply"
                  rows={2}
                  value={convReply}
                  onChange={e => setConvReply(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendConvReply(); } }}
                  placeholder="Reply as human agent… (Enter to send, Shift+Enter for a new line)"
                  className="min-w-0 flex-1 resize-y rounded-xl border border-hairline bg-surface-2 px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                />
                <button type="button" onClick={sendConvReply} disabled={sendingConvReply || !convReply.trim()} aria-busy={sendingConvReply} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:opacity-50">
                  {sendingConvReply ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} {sendingConvReply ? 'Sending…' : 'Send'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
      </div>
    </div>
  );
}
