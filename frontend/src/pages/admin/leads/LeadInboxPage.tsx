import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '../../../components/ui/Card';
import { Badge } from '../../../components/ui/Badge';
import { Pagination } from '../../../components/ui/Pagination';
import { AppLayout } from '../../../layouts/AppLayout';
import { fetchLeads, updateSessionStatus } from '../../../hooks/useConversationIntelligence';
import { personaLabel, funnelLabel, statusLabel, statusVariant } from '../../../types/conversation-intelligence';
import type { SidebarItem } from '../../../layouts/Sidebar';
import type { LeadSummary } from '../../../types/conversation-intelligence';
import { apiClient } from '../../../lib/api-client';

interface BookingRequest {
  id: string;
  kind: string | null;
  status: string;
  name: string | null;
  contact: string | null;
  date: string | null;
  time: string | null;
  service: string | null;
  partySize: number | null;
  requestedAt: string;
}

const NAV_ITEMS: SidebarItem[] = [
  { label: 'Dashboard', href: '/dashboard' },
  { label: 'Leads', href: '/dashboard/leads', active: true },
  { label: 'Follow-ups', href: '/dashboard/followups' },
  { label: 'Conversations', href: '/dashboard/conversations' },
  { label: 'Analytics', href: '/dashboard/analytics' },
  { label: 'Knowledge', href: '/dashboard/knowledge' },
  { label: 'Onboarding', href: '/dashboard/onboarding' },
];

export default function LeadInboxPage() {
  const navigate = useNavigate();
  const [leads, setLeads] = useState<LeadSummary[]>([]);
  const [bookings, setBookings] = useState<BookingRequest[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const pageSize = 20;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchLeads(pageSize, page * pageSize);
      setLeads(res.leads);
      setTotal(res.total);
      try {
        const bookingRes = await apiClient.get<{ bookings: BookingRequest[] }>('/leads/bookings');
        setBookings(bookingRes.bookings || []);
      } catch { setBookings([]); }
    } catch {} finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => { load(); }, [load]);

  const handleNavigate = (item: SidebarItem) => {
    if (item.href) navigate(item.href);
  };

  const handleStatus = async (sessionId: string, status: string) => {
    try {
      await updateSessionStatus(sessionId, status);
      load();
    } catch {}
  };

  const totalPages = Math.ceil(total / pageSize);

  return (
    <AppLayout sidebarItems={NAV_ITEMS} onNavigate={handleNavigate} workspaceName="Conversation Engine">
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-bold text-[var(--color-neutral-900)]">Lead Inbox</h1>
          <p className="text-sm text-[var(--color-neutral-500)] mt-1">{total} qualified leads</p>
        </div>


        <Card>
          <CardHeader><CardTitle>Booking requests</CardTitle></CardHeader>
          <CardContent>
            <p className="text-sm text-[var(--color-neutral-500)] mb-3">
              Requests from the website widget. Each one still needs your team to confirm with the visitor — nothing here is auto-confirmed.
            </p>
            {bookings.length === 0 ? (
              <p className="text-sm text-[var(--color-neutral-500)] py-4 text-center">No booking requests yet. Demo, appointment and table requests will appear here.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[var(--color-neutral-200)]">
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Request</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Visitor</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Preferred</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Service</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bookings.map(booking => (
                      <tr key={booking.id} className="border-b border-[var(--color-neutral-100)]">
                        <td className="py-3 capitalize text-[var(--color-neutral-800)]">{booking.kind || 'Booking'}</td>
                        <td className="py-3 text-[var(--color-neutral-700)]">
                          <div className="font-medium">{booking.name || '—'}</div>
                          <div className="text-xs text-[var(--color-neutral-500)]">{booking.contact || 'No contact'}</div>
                        </td>
                        <td className="py-3 text-[var(--color-neutral-700)]">{booking.date || '—'}{booking.time ? ` at ${booking.time}` : ''}</td>
                        <td className="py-3 text-[var(--color-neutral-700)]">{booking.service || '—'}</td>
                        <td className="py-3"><Badge variant="info" size="sm">Requested — not confirmed</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Leads</CardTitle></CardHeader>
          <CardContent>
            {loading ? (
              <div className="space-y-3">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-16 bg-[var(--color-neutral-50)] animate-pulse rounded-lg" />
                ))}
              </div>
            ) : leads.length === 0 ? (
              <p className="text-sm text-[var(--color-neutral-500)] py-8 text-center">No leads yet. Qualified conversations will appear here.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[var(--color-neutral-200)]">
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Lead</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Contact</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Persona</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Stage</th>
                      <th className="text-center py-2 font-medium text-[var(--color-neutral-500)]">Intent</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Owner</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Status</th>
                      <th className="text-right py-2 font-medium text-[var(--color-neutral-500)]">Turns</th>
                      <th className="text-right py-2 font-medium text-[var(--color-neutral-500)]">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leads.map(lead => (
                      <tr key={lead.sessionId} className="border-b border-[var(--color-neutral-100)] hover:bg-[var(--color-neutral-50)] cursor-pointer" onClick={() => navigate(`/dashboard/conversations/${lead.sessionId}`)}>
                        <td className="py-3 text-[var(--color-neutral-800)]">
                          <div className="font-medium">{lead.name || lead.company || '—'}</div>
                          <div className="font-mono text-xs text-[var(--color-neutral-400)]">{lead.sessionId.slice(0, 8)}…</div>
                        </td>
                        <td className="py-3 text-[var(--color-neutral-700)]">
                          {lead.email ? (
                            <a href={`mailto:${lead.email}`} className="block hover:underline" onClick={e => e.stopPropagation()}>{lead.email}</a>
                          ) : (
                            <span className="block text-[var(--color-neutral-400)]">No email</span>
                          )}
                          {lead.phone ? (
                            <a href={`tel:${lead.phone}`} className="block text-xs text-[var(--color-neutral-500)] hover:underline" onClick={e => e.stopPropagation()}>{lead.phone}</a>
                          ) : (
                            <span className="block text-xs text-[var(--color-neutral-400)]">No phone</span>
                          )}
                        </td>
                        <td className="py-3"><Badge variant="info" size="sm">{personaLabel(lead.persona)}</Badge></td>
                        <td className="py-3 text-[var(--color-neutral-700)]">{funnelLabel(lead.funnelStage)}</td>
                        <td className="py-3 text-center">
                          {lead.buyingIntentDetected ? (
                            <Badge variant="success" size="sm">Yes</Badge>
                          ) : (
                            <span className="text-[var(--color-neutral-400)]">—</span>
                          )}
                        </td>
                        <td className="py-3 text-[var(--color-neutral-700)]">{lead.owner || '—'}</td>
                        <td className="py-3">
                          <Badge variant={statusVariant(lead.status || 'new')} size="sm">{statusLabel(lead.status || 'new')}</Badge>
                        </td>
                        <td className="py-3 text-right text-[var(--color-neutral-500)]">{lead.turnCount}</td>
                        <td className="py-3 text-right">
                          <div className="flex gap-1 justify-end" onClick={e => e.stopPropagation()}>
                            <select
                              className="text-xs border border-[var(--color-neutral-200)] rounded px-1 py-0.5"
                              value={lead.status || 'new'}
                              onChange={e => handleStatus(lead.sessionId, e.target.value)}
                            >
                              <option value="new">New</option>
                              <option value="working">Working</option>
                              <option value="qualified">Qualified</option>
                              <option value="won">Won</option>
                              <option value="lost">Lost</option>
                            </select>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {totalPages > 1 && (
              <div className="mt-4">
                <Pagination currentPage={page + 1} totalPages={totalPages} onPageChange={p => setPage(p - 1)} />
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
