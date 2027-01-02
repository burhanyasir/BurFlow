import { useState, useEffect, useCallback } from 'react';
import { cn } from '../../../utils/cn';
import { API_BASE } from '../../../lib/api-client';
import { ownerFetchJson } from '../../../lib/owner-fetch-core';
import { safeMailtoHref } from '../../../lib/safe-url';
import { safeImageUrl } from '../../../lib/branding-safe';
import { ownerTranscriptCoverageNote } from '../../../lib/owner-powers-core';
import { HBar } from '../../../components/dash/charts';
import {
  Inbox, MessageSquare, CreditCard, Send, CheckCircle, XCircle,
  Mail, Loader2, ArrowLeft, AlertTriangle, RefreshCw, Search, X,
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
  // Bounded one-shot reads via the shared core (lat0832): GET/HEAD
  // settle at 30s on a hung socket, mutations stay unbounded.
  return ownerFetchJson<T>(`${API_BASE}/support${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
}

// Plain words for raw statuses, and waiting items first (oldest waiting
// first, so nobody sits unanswered while newer items jump the queue).
function humanise(value: string | null | undefined): string {
  if (!value) return '—';
  const words = String(value).replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '—';
}

function ticketStatusLabel(status: string): string {
  if (status === 'open') return 'Waiting for you';
  if (status === 'replied') return 'You replied';
  if (status === 'closed') return 'Closed';
  return humanise(status);
}

function paymentStatusLabel(status: string): string {
  if (status === 'pending') return 'Waiting for you';
  if (status === 'approved') return 'Approved';
  if (status === 'rejected') return 'Rejected';
  return humanise(status);
}

function planLabel(plan: string | null | undefined): string {
  return humanise(plan);
}

const timeOf = (value: string | null | undefined) => {
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isNaN(t) ? 0 : t;
};

export default function OwnerInbox() {
  const [tab, setTab] = useState<InboxTab>('tickets');
  const [listSearch, setListSearch] = useState('');
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [chatConvs, setChatConvs] = useState<AgentConversation[]>([]);
  const [payments, setPayments] = useState<PaymentConfirmation[]>([]);
  // Exact server totals (dash1853): lists are capped waiting-first,
  // so badges/"All clear" must read waitingTotal, not the loaded page.
  const [ticketsTotal, setTicketsTotal] = useState<number | null>(null);
  const [ticketsWaitingTotal, setTicketsWaitingTotal] = useState<number | null>(null);
  const [convsTotal, setConvsTotal] = useState<number | null>(null);
  const [paymentsTotal, setPaymentsTotal] = useState<number | null>(null);
  const [paymentsWaitingTotal, setPaymentsWaitingTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const [selectedTicket, setSelectedTicket] = useState<SupportTicket | null>(null);
  const [ticketMessages, setTicketMessages] = useState<SupportMessage[]>([]);
  // Exact ticket-thread total (dash2053): the endpoint ships the
  // latest 200 messages; past that the cut must be named, not hidden.
  const [ticketMessagesTotal, setTicketMessagesTotal] = useState<number | null>(null);
  const [newMessage, setNewMessage] = useState('');
  const [sending, setSending] = useState(false);

  const [selectedConv, setSelectedConv] = useState<AgentConversation | null>(null);
  const [convMessages, setConvMessages] = useState<ChatMessage[]>([]);
  // Exact transcript total (dash1353): the endpoint ships the latest
  // 100 messages; past that the cut must be named, not hidden.
  const [convMessagesTotal, setConvMessagesTotal] = useState<number | null>(null);
  const [convReply, setConvReply] = useState('');
  const [sendingConvReply, setSendingConvReply] = useState(false);

  const [selectedPayment, setSelectedPayment] = useState<PaymentConfirmation | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Which lists failed, so their empty state can say "not loaded"
  // instead of falsely claiming nobody is waiting.
  const [failedLists, setFailedLists] = useState<InboxTab[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<'approve' | 'reject' | 'close' | null>(null);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    const [ticketsRes, chatRes, paymentsRes] = await Promise.allSettled([
      ownerFetch<{ tickets: SupportTicket[]; total?: number; waitingTotal?: number }>('/tickets'),
      ownerFetch<{ conversations: AgentConversation[]; total?: number }>('/agent-conversations?limit=50'),
      ownerFetch<{ payments: PaymentConfirmation[]; total?: number; waitingTotal?: number }>('/payments'),
    ]);
    if (ticketsRes.status === 'fulfilled') {
      setTickets(ticketsRes.value.tickets || []);
      setTicketsTotal(typeof ticketsRes.value.total === 'number' ? ticketsRes.value.total : null);
      setTicketsWaitingTotal(typeof ticketsRes.value.waitingTotal === 'number' ? ticketsRes.value.waitingTotal : null);
    }
    if (chatRes.status === 'fulfilled') {
      setChatConvs(chatRes.value.conversations || []);
      setConvsTotal(typeof chatRes.value.total === 'number' ? chatRes.value.total : null);
    }
    if (paymentsRes.status === 'fulfilled') {
      setPayments(paymentsRes.value.payments || []);
      setPaymentsTotal(typeof paymentsRes.value.total === 'number' ? paymentsRes.value.total : null);
      setPaymentsWaitingTotal(typeof paymentsRes.value.waitingTotal === 'number' ? paymentsRes.value.waitingTotal : null);
    }
    // Surface partial failures instead of silently showing empty lists.
    setFailedLists([
      ticketsRes.status === 'rejected' ? 'tickets' as InboxTab : null,
      chatRes.status === 'rejected' ? 'conversations' as InboxTab : null,
      paymentsRes.status === 'rejected' ? 'payments' as InboxTab : null,
    ].filter(Boolean) as InboxTab[]);
    const failed = [
      ticketsRes.status === 'rejected' ? 'support messages' : null,
      chatRes.status === 'rejected' ? 'visitor chats' : null,
      paymentsRes.status === 'rejected' ? 'payment proofs' : null,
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
    setTicketMessagesTotal(null);
    setMessagesLoading(true);
    try {
      const res = await ownerFetch<{ messages: SupportMessage[]; total?: number }>(`/tickets/${ticket.id}`);
      setTicketMessages(res.messages || []);
      setTicketMessagesTotal(typeof res.total === 'number' ? res.total : null);
    } catch (err: any) {
      setError(err?.message || 'Could not load this support conversation. Retry before replying.');
    } finally { setMessagesLoading(false); }
  };

  const sendMessage = async () => {
    if (!selectedTicket || !newMessage.trim()) return;
    setSending(true);
    try {
      await ownerFetch(`/tickets/${selectedTicket.id}/messages`, {
        method: 'POST', body: JSON.stringify({ content: newMessage.trim() }),
      });
      setNewMessage('');
      const res = await ownerFetch<{ messages: SupportMessage[]; total?: number }>(`/tickets/${selectedTicket.id}`);
      setTicketMessages(res.messages || []);
      setTicketMessagesTotal(typeof res.total === 'number' ? res.total : null);
      await loadInbox();
    } catch (err: any) { setError(err?.message || 'Reply was not sent — your draft is kept below.'); } finally { setSending(false); }
  };

  const closeTicket = async (ticket: SupportTicket) => {
    if (!window.confirm(`Close the support conversation "\u2068${ticket.subject}\u2069" from \u2068${ticket.user_email}\u2069? They can still email you.`)) return;
    setActionBusy('close');
    try {
      await ownerFetch(`/tickets/${ticket.id}/close`, { method: 'POST' });
      await loadInbox();
      if (selectedTicket?.id === ticket.id) setSelectedTicket(null);
    } catch (err: any) {
      setError(err?.message || 'Could not close this support conversation.');
    } finally { setActionBusy(null); }
  };

  const openConversation = async (conv: AgentConversation) => {
    setSelectedConv(conv);
    setSelectedTicket(null);
    setSelectedPayment(null);
    setConvMessages([]);
    setMessagesLoading(true);
    try {
      const res = await ownerFetch<{ messages: ChatMessage[]; total?: number }>(`/agent-conversations/${conv.id}/messages`);
      setConvMessages(res.messages || []);
      setConvMessagesTotal(typeof res.total === 'number' ? res.total : null);
    } catch (err: any) {
      setError(err?.message || 'Could not load this visitor chat. Retry before replying.');
    } finally { setMessagesLoading(false); }
  };

  const sendConvReply = async () => {
    if (!selectedConv || !convReply.trim()) return;
    setSendingConvReply(true);
    try {
      await ownerFetch(`/agent-conversations/${selectedConv.id}/reply`, {
        method: 'POST', body: JSON.stringify({ content: convReply.trim() }),
      });
      setConvReply('');
      const res = await ownerFetch<{ messages: ChatMessage[]; total?: number }>(`/agent-conversations/${selectedConv.id}/messages`);
      setConvMessages(res.messages || []);
      setConvMessagesTotal(typeof res.total === 'number' ? res.total : null);
    } catch (err: any) { setError(err?.message || 'Reply was not sent — your draft is kept below.'); } finally { setSendingConvReply(false); }
  };

  const approvePayment = async (payment: PaymentConfirmation) => {
    if (!window.confirm(`Approve ${payment.amount} ${payment.currency} from \u2068${payment.user_email}\u2069 and start their ${planLabel(payment.requested_plan)} plan?`)) return;
    setActionBusy('approve');
    try {
      await ownerFetch(`/payments/${payment.id}/approve`, { method: 'POST', body: JSON.stringify({ notes: 'Approved via inbox' }) });
      await loadInbox();
      setSelectedPayment(null);
    } catch (err: any) {
      setError(err?.message || 'Approval failed — this payment is still waiting for you. Check before retrying.');
    } finally { setActionBusy(null); }
  };

  const rejectPayment = async (payment: PaymentConfirmation) => {
    if (!window.confirm(`Reject the ${payment.amount} ${payment.currency} ${planLabel(payment.requested_plan)} payment from \u2068${payment.user_email}\u2069? Their plan will not start.`)) return;
    setActionBusy('reject');
    try {
      await ownerFetch(`/payments/${payment.id}/reject`, { method: 'POST', body: JSON.stringify({ reason: 'Rejected' }) });
      await loadInbox();
      setSelectedPayment(null);
    } catch (err: any) {
      setError(err?.message || 'Rejection failed — this payment is still waiting for you.');
    } finally { setActionBusy(null); }
  };

  const fmtDate = (d: string | null) => d ? new Date(d).toLocaleString() : '—';
  const openTickets = ticketsWaitingTotal ?? tickets.filter(t => t.status === 'open').length;
  const pendingPayments = paymentsWaitingTotal ?? payments.filter(p => p.status === 'pending').length;
  const ticketRank = (t: SupportTicket) => t.status === 'open' ? 0 : t.status === 'replied' ? 1 : 2;
  const sortedTickets = [...tickets].sort((a, b) =>
    ticketRank(a) - ticketRank(b) ||
    (ticketRank(a) === 0 ? timeOf(a.updated_at) - timeOf(b.updated_at) : timeOf(b.updated_at) - timeOf(a.updated_at)));
  const sortedPayments = [...payments].sort((a, b) =>
    (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1) ||
    (a.status === 'pending' ? timeOf(a.created_at) - timeOf(b.created_at) : timeOf(b.created_at) - timeOf(a.created_at)));
  const sortedConvs = [...chatConvs].sort((a, b) => timeOf(b.last_message_at) - timeOf(a.last_message_at));
  const needle = listSearch.trim().toLowerCase();
  const matches = (...fields: (string | null | undefined)[]) =>
    !needle || fields.some((f) => (f || '').toLowerCase().includes(needle));
  const visibleTickets = sortedTickets.filter((t) => matches(t.user_email, t.user_name, t.subject));
  const visibleConvs = sortedConvs.filter((c) => matches(c.tenant_name, c.last_message, c.status));
  const visiblePayments = sortedPayments.filter((pay) => matches(pay.user_email, pay.requested_plan, pay.status));
  const hasSelection = !!(selectedTicket || selectedConv || selectedPayment);
  const clearSelection = () => { setSelectedTicket(null); setSelectedConv(null); setSelectedPayment(null); };
  const backButton = (
    <button type="button" onClick={clearSelection} className="mb-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold text-foreground md:hidden">
      <ArrowLeft className="size-4" /> Back to inbox
    </button>
  );

  return (
    <div className="flex h-[calc(100dvh-11rem)] min-h-[28rem] flex-col overflow-hidden rounded-3xl border border-hairline bg-surface shadow-soft sm:h-[calc(100dvh-9rem)]">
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
          <h2 className="font-display text-base font-bold tracking-tight flex items-center gap-2">
            <Inbox className="size-4 text-warning-300" /> Needs your reply
          </h2>
          {!loading && !error && (
            openTickets + pendingPayments === 0 ? (
              <p className="mb-3 mt-2 rounded-full border border-hairline bg-surface px-4 py-2 text-xs text-foreground">All clear — nothing is waiting for you here.</p>
            ) : (
              <div className="mb-4 mt-3 space-y-2.5" aria-label="Waiting items">
                <HBar label="Support waiting" value={openTickets} max={Math.max(openTickets, pendingPayments, 1)} />
                <HBar label="Payments waiting" value={pendingPayments} max={Math.max(openTickets, pendingPayments, 1)} muted />
              </div>
            )
          )}
          <div className="space-y-1">
            {([
              { key: 'tickets' as InboxTab, label: 'Support messages', icon: <MessageSquare className="size-3.5" />, badge: openTickets },
              { key: 'conversations' as InboxTab, label: 'Visitor chats', icon: <Mail className="size-3.5" />, badge: null },
              { key: 'payments' as InboxTab, label: 'Payment proofs to check', icon: <CreditCard className="size-3.5" />, badge: pendingPayments },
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
                <span className="flex-1 text-start">{item.label}</span>
                {item.badge !== null && item.badge > 0 && (
                  <span aria-label={`${item.badge} waiting for you`} title={`${item.badge} waiting for you`} className="rounded-full bg-warning-300/20 px-1.5 py-0.5 text-xs font-bold text-warning-300">{item.badge}</span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="px-4 pb-4">
          <div className="relative">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <label htmlFor="owner-inbox-search" className="sr-only">Search this list by email, business, or words</label>
            <input
              id="owner-inbox-search"
              dir="auto"
              type="search"
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              placeholder="Search this list…"
              className="min-h-11 w-full rounded-full border border-hairline bg-surface ps-9 pe-11 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/40"
            />
            {listSearch && (
              <button type="button" aria-label="Clear inbox search" onClick={() => setListSearch('')} className="absolute end-1 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:text-foreground">
                <X className="size-4" />
              </button>
            )}
          </div>
          {needle && (
            <p className="mt-2 text-xs text-muted-foreground">Searching the items loaded here — older items past the list limit are not searched.</p>
          )}
        </div>

        {/* List */}
        <div className="border-t border-hairline">
          {loading ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>
          ) : tab === 'tickets' ? (
            visibleTickets.length === 0 ? (
              <div className="p-4 text-center">
                <p className="text-sm font-medium text-foreground">{failedLists.includes('tickets') ? 'Support messages could not be loaded — this is not an empty list.' : needle && sortedTickets.length > 0 ? 'No loaded support messages match your search.' : 'No support messages.'}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{failedLists.includes('tickets') ? 'Retry above before assuming nobody is waiting.' : 'When a customer asks BurFlow for help, their message appears here, waiting ones first.'}</p>
                {pendingPayments > 0
                  ? <button type="button" onClick={() => setTab('payments')} className="mt-3 inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">Check {pendingPayments} waiting payment {pendingPayments === 1 ? 'proof' : 'proofs'}</button>
                  : <button type="button" onClick={loadInbox} className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold"><RefreshCw className="size-4" /> Refresh</button>}
              </div>
            ) :
            <>
            {ticketsTotal !== null && ticketsTotal > sortedTickets.length && (
              <p className="border-b border-hairline px-4 py-2 text-xs text-muted-foreground">Showing {sortedTickets.length} of {ticketsTotal} support messages — waiting ones first, then the most recent. Older closed messages are not listed here.</p>
            )}
            {visibleTickets.map(t => (
              <button key={t.id} aria-current={selectedTicket?.id === t.id || undefined} onClick={() => openTicket(t)} className={cn('w-full border-b border-hairline px-4 py-3 text-start transition hover:bg-surface-2', selectedTicket?.id === t.id && 'bg-surface-2')}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium min-w-0 flex-1 truncate">{t.user_email}</span>
                  <span className={cn('rounded-full px-1.5 py-0.5 text-xs font-bold', t.status === 'open' ? 'bg-warning-300/20 text-warning-300' : t.status === 'replied' ? 'bg-info-300/20 text-info-300' : 'bg-surface-2 text-muted-foreground')}>{ticketStatusLabel(t.status)}</span>
                </div>
                <p dir="auto" className="text-xs text-muted-foreground mt-0.5 truncate">{t.subject}</p>
                <p className="text-xs text-muted-foreground/60 mt-0.5">{t.status === 'open' ? 'Waiting since' : 'Last update'} {fmtDate(t.updated_at)}</p>
              </button>
            ))}
            </>
          ) : tab === 'conversations' ? (
            visibleConvs.length === 0 ? (
              <div className="p-4 text-center">
                <p className="text-sm font-medium text-foreground">{failedLists.includes('conversations') ? 'Visitor chats could not be loaded — this is not an empty list.' : needle && sortedConvs.length > 0 ? 'No loaded visitor chats match your search.' : 'No visitor chats yet.'}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">When a visitor talks to a business agent on its website, the chat appears here so you can read it or reply yourself.</p>
                <button type="button" onClick={loadInbox} className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold"><RefreshCw className="size-4" /> Refresh</button>
              </div>
            ) :
            <>
            {convsTotal !== null && convsTotal > sortedConvs.length && (
              <p className="border-b border-hairline px-4 py-2 text-xs text-muted-foreground">Showing {sortedConvs.length} of {convsTotal} visitor chats — the most recent first. Older chats are not listed here.</p>
            )}
            {visibleConvs.map(c => (
              <button key={c.id} aria-current={selectedConv?.id === c.id || undefined} onClick={() => openConversation(c)} className={cn('w-full border-b border-hairline px-4 py-3 text-start transition hover:bg-surface-2', selectedConv?.id === c.id && 'bg-surface-2')}>
                <div className="flex items-center justify-between gap-2">
                  <span dir="auto" className="text-sm font-medium min-w-0 flex-1 truncate">{c.tenant_name || 'Visitor chat'}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{c.message_count} {c.message_count === 1 ? 'message' : 'messages'}</span>
                </div>
                <p dir="auto" className="text-xs text-muted-foreground mt-0.5 truncate">{c.last_message || 'No messages yet'}</p>
                <p className="text-xs text-muted-foreground/60 mt-0.5">{c.status ? `${humanise(c.status)} · ` : ''}Last message {fmtDate(c.last_message_at)}</p>
              </button>
            ))}
            </>
          ) : (
            visiblePayments.length === 0 ? (
              <div className="p-4 text-center">
                <p className="text-sm font-medium text-foreground">{failedLists.includes('payments') ? 'Payment proofs could not be loaded — this is not an empty list.' : needle && sortedPayments.length > 0 ? 'No loaded payment proofs match your search.' : 'No payment proofs.'}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">When someone pays outside the normal checkout and sends proof, it appears here for you to approve or reject.</p>
                {openTickets > 0
                  ? <button type="button" onClick={() => setTab('tickets')} className="mt-3 inline-flex min-h-11 items-center rounded-full border border-primary/30 bg-primary/10 px-4 text-sm font-semibold text-primary">Read {openTickets} waiting support {openTickets === 1 ? 'message' : 'messages'}</button>
                  : <button type="button" onClick={loadInbox} className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-sm font-semibold"><RefreshCw className="size-4" /> Refresh</button>}
              </div>
            ) :
            <>
            {paymentsTotal !== null && paymentsTotal > sortedPayments.length && (
              <p className="border-b border-hairline px-4 py-2 text-xs text-muted-foreground">Showing {sortedPayments.length} of {paymentsTotal} payment proofs — waiting ones first, then the most recent. Older decided proofs are not listed here.</p>
            )}
            {visiblePayments.map(p => (
              <button key={p.id} aria-current={selectedPayment?.id === p.id || undefined} onClick={() => { setSelectedPayment(p); setSelectedTicket(null); setSelectedConv(null); }} className={cn('w-full border-b border-hairline px-4 py-3 text-start transition hover:bg-surface-2', selectedPayment?.id === p.id && 'bg-surface-2')}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium min-w-0 flex-1 truncate">{p.user_email}</span>
                  <span className={cn('rounded-full px-1.5 py-0.5 text-xs font-bold', p.status === 'pending' ? 'bg-warning-300/20 text-warning-300' : p.status === 'approved' ? 'bg-success-300/20 text-success-300' : 'bg-error-300/20 text-error-300')}>{paymentStatusLabel(p.status)}</span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">{planLabel(p.requested_plan)} plan &middot; {p.amount} {p.currency}</p>
                <p className="text-xs text-muted-foreground/60 mt-0.5">{p.status === 'pending' ? 'Waiting since' : 'Sent'} {fmtDate(p.created_at)}</p>
              </button>
            ))}
            </>
          )}
        </div>
      </div>

      {/* Detail: hidden on mobile until an item is opened */}
      <div className={cn('min-w-0 flex-1 overflow-y-auto', hasSelection ? 'block' : 'hidden md:block')}>
        {!selectedTicket && !selectedConv && !selectedPayment ? (
          <div className="flex h-full items-center justify-center">
            <div className="text-center">
              <Inbox className="mx-auto mb-3 size-8 text-muted-foreground/40" />
              <p className="text-sm font-medium text-foreground">Pick an item on the left to open it.</p>
              <p className="mt-1 text-xs text-muted-foreground/60">
                {tab === 'tickets' && (openTickets > 0 ? `${openTickets} support ${openTickets === 1 ? 'message is' : 'messages are'} waiting for your reply.` : 'Support messages from your customers appear here.')}
                {tab === 'conversations' && 'Read what visitors said to a business agent, and reply yourself if needed.'}
                {tab === 'payments' && (pendingPayments > 0 ? `${pendingPayments} payment ${pendingPayments === 1 ? 'proof needs' : 'proofs need'} your decision.` : 'Check payment proof here, then approve to start the plan or reject it.')}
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
                  <p className="text-xs text-muted-foreground">{planLabel(selectedPayment.requested_plan)} plan &middot; {selectedPayment.amount} {selectedPayment.currency} &middot; paid {['year', 'yearly', 'annual'].includes(selectedPayment.billing_period) ? 'yearly' : 'monthly'}</p>
                </div>
                <span className={cn('rounded-full px-2.5 py-1 text-xs font-bold', selectedPayment.status === 'pending' ? 'bg-warning-300/20 text-warning-300' : selectedPayment.status === 'approved' ? 'bg-success-300/20 text-success-300' : 'bg-error-300/20 text-error-300')}>{paymentStatusLabel(selectedPayment.status)}</span>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-6 space-y-4 sm:px-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-hairline bg-surface-2 p-4 space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Account they paid into</p>
                  <p className="break-all font-mono text-lg font-bold">{selectedPayment.wallet_account}</p>
                </div>
                <div className="rounded-xl border border-hairline bg-surface-2 p-4 space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Proof sent on</p>
                  <p className="text-sm">{fmtDate(selectedPayment.created_at)}</p>
                </div>
              </div>

              {safeImageUrl(selectedPayment.screenshot_url) ? (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Payment proof they sent</p>
                  <div className="rounded-xl border border-hairline overflow-hidden">
                    {/* Customer-supplied stored URL (security131): render
                        only through safeImageUrl, and send no Referer —
                        the proof host must not learn the owner inbox URL. */}
                    <img src={safeImageUrl(selectedPayment.screenshot_url)} referrerPolicy="no-referrer" alt="Payment proof sent by the customer" className="w-full max-h-[500px] object-contain bg-black/20" />
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-hairline bg-surface-2 p-6 text-center">
                  <p className="text-sm font-medium text-foreground">No payment proof was sent.</p>
                  <p className="text-xs text-muted-foreground/60 mt-1">Check the amount and account above before approving — there is no picture to check against.</p>
                </div>
              )}

              {selectedPayment.status === 'pending' && (
                <>
                <p className="text-sm text-muted-foreground">Next step: check the proof matches the amount and account, then approve to start their plan — or reject it.</p>
                <div className="flex flex-wrap gap-3">
                  <button type="button" onClick={() => approvePayment(selectedPayment)} disabled={actionBusy !== null} aria-busy={actionBusy === 'approve'} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-success-300/25 px-5 py-2.5 text-sm font-semibold text-success-500 transition hover:bg-success-300/40 disabled:cursor-not-allowed disabled:opacity-60">
                    {actionBusy === 'approve' ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle className="size-4" />}
                    {actionBusy === 'approve' ? 'Approving…' : 'Approve & start their plan'}
                  </button>
                  <button type="button" onClick={() => rejectPayment(selectedPayment)} disabled={actionBusy !== null} aria-busy={actionBusy === 'reject'} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-error-300/25 px-5 py-2.5 text-sm font-semibold text-error-500 transition hover:bg-error-300/40 disabled:cursor-not-allowed disabled:opacity-60">
                    {actionBusy === 'reject' ? <Loader2 className="size-4 animate-spin" /> : <XCircle className="size-4" />}
                    {actionBusy === 'reject' ? 'Rejecting…' : 'Reject payment'}
                  </button>
                </div>
                </>
              )}
            </div>
          </div>
        ) : selectedTicket ? (
          <div className="flex h-full flex-col">
            <div className="border-b border-hairline px-4 py-4 sm:px-6">
              {backButton}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 dir="auto" className="break-words text-base font-bold">{selectedTicket.subject}</h3>
                  <p className="text-xs text-muted-foreground">{selectedTicket.user_email} &middot; {fmtDate(selectedTicket.created_at)}</p>
                </div>
                <div className="flex gap-2">
                  <a href={safeMailtoHref(selectedTicket.user_email)} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-hairline bg-surface-2 px-3 py-1.5 text-sm text-muted-foreground transition hover:bg-surface">
                    <Mail className="size-4" /> Email
                  </a>
                  {selectedTicket.status !== 'closed' ? (
                    <button type="button" onClick={() => closeTicket(selectedTicket)} disabled={actionBusy !== null} aria-busy={actionBusy === 'close'} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-hairline bg-surface-2 px-3 py-1.5 text-sm text-muted-foreground transition hover:bg-surface disabled:cursor-not-allowed disabled:opacity-60">
                      {actionBusy === 'close' ? <Loader2 className="size-4 animate-spin" /> : <XCircle className="size-4" />}
                      {actionBusy === 'close' ? 'Closing…' : 'Close conversation'}
                    </button>
                  ) : (
                    <span className="inline-flex min-h-11 items-center rounded-lg bg-surface-2 px-3 py-1.5 text-sm text-muted-foreground">Closed</span>
                  )}
                </div>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3 sm:px-6">
              {messagesLoading && ticketMessages.length === 0 && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading messages…</p>
              )}
              {!messagesLoading && ticketMessages.length === 0 && (
                <p className="text-sm text-muted-foreground">No messages in this conversation yet.</p>
              )}
              {ownerTranscriptCoverageNote(ticketMessages.length, ticketMessagesTotal) && (
                <p role="status" className="text-xs text-muted-foreground">
                  {ownerTranscriptCoverageNote(ticketMessages.length, ticketMessagesTotal)}
                </p>
              )}
              {ticketMessages.map(m => (
                <div key={m.id} className={cn('max-w-[92%] sm:max-w-[80%] rounded-2xl px-4 py-3', m.sender_type === 'owner' ? 'ml-auto bg-primary/10 border border-primary/20' : 'bg-surface-2 border border-hairline')}>
                  <p className="text-xs font-medium mb-1">{m.sender_type === 'owner' ? 'You' : m.sender_email}</p>
                  <p dir="auto" className="text-sm whitespace-pre-wrap">{m.content}</p>
                  {safeImageUrl(m.attachment_url) && (
                    <img src={safeImageUrl(m.attachment_url)} referrerPolicy="no-referrer" alt="Attachment sent with this message" className="mt-2 max-h-64 w-full rounded-xl object-contain" />
                  )}
                  <p className="text-xs text-muted-foreground/60 mt-1">{fmtDate(m.created_at)}</p>
                </div>
              ))}
            </div>
            <div className="border-t border-hairline px-4 py-3 sm:px-6">
              <label htmlFor="owner-ticket-reply" className="mb-1.5 block text-sm font-medium text-foreground">{selectedTicket.status === 'closed' ? `Reply to ${selectedTicket.user_email} — this reopens the conversation` : `Reply to ${selectedTicket.user_email}`}</label>
              <div className="flex items-end gap-2">
                <textarea
                  id="owner-ticket-reply"
                  dir="auto"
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
              <h3 dir="auto" className="break-words text-base font-bold">{selectedConv.tenant_name || 'Visitor chat'}</h3>
              <p className="text-xs text-muted-foreground">{selectedConv.message_count} {selectedConv.message_count === 1 ? 'message' : 'messages'} &middot; started {fmtDate(selectedConv.started_at)}{selectedConv.status ? ` &middot; ${humanise(selectedConv.status)}` : ''}</p>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3 sm:px-6">
              {messagesLoading && convMessages.length === 0 && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading messages…</p>
              )}
              {!messagesLoading && convMessages.length === 0 && (
                <p className="text-sm text-muted-foreground">No messages in this conversation yet.</p>
              )}
              {ownerTranscriptCoverageNote(convMessages.length, convMessagesTotal) && (
                <p role="status" className="text-xs text-muted-foreground">
                  {ownerTranscriptCoverageNote(convMessages.length, convMessagesTotal)}
                </p>
              )}
              {convMessages.map(m => (
                <div key={m.id} className={cn('max-w-[92%] sm:max-w-[80%] rounded-2xl px-4 py-3', m.role === 'user' ? 'bg-surface-2 border border-hairline' : m.sender === 'agent' ? 'ml-auto bg-warning-300/10 border border-warning-300/20' : 'ml-auto bg-primary/10 border border-primary/20')}>
                  <p className="text-xs font-medium mb-1">{m.role === 'user' ? 'Visitor' : m.sender === 'agent' ? 'You (human reply)' : 'BurFlow agent'}</p>
                  <p dir="auto" className="text-sm whitespace-pre-wrap">{m.content}</p>
                  <p className="text-xs text-muted-foreground/60 mt-1">{fmtDate(m.created_at)}</p>
                </div>
              ))}
            </div>
            <div className="border-t border-hairline px-4 py-3 sm:px-6">
              <label htmlFor="owner-conv-reply" className="mb-1.5 block text-sm font-medium text-foreground">Reply yourself — the visitor sees a human reply</label>
              <div className="flex items-end gap-2">
                <textarea
                  id="owner-conv-reply"
                  dir="auto"
                  rows={2}
                  value={convReply}
                  onChange={e => setConvReply(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendConvReply(); } }}
                  placeholder="Write your reply… (Enter to send, Shift+Enter for a new line)"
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
