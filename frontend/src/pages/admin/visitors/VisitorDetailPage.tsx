import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, MessageSquare } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { Chip, DashButton, EmptyState, ErrorBanner, PageHead, Panel, PanelHead, Skeleton, StatCard } from '../../../components/dash/ui';
import { useSessionDetail } from '../../../hooks/useConversationIntelligence';
import { funnelLabel, personaLabel, statusLabel, eventTypeLabel } from '../../../types/conversation-intelligence';
import { useBusinessKind } from '../../../lib/business-kind';

/**
 * Visitor detail — Claude screen 09 (desktop + mobile), same Command
 * Centre format. One visitor session in full: how far they got, their
 * journey timeline, the chat transcript, and the consent/privacy
 * position. Real session data only; page-by-page dwell is aggregate
 * (Command centre), so nothing per-page is invented here.
 */

function when(value: string): string {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function VisitorDetailPage() {
  const navigate = useNavigate();
  const { kind } = useBusinessKind();
  const { sessionId } = useParams<{ sessionId: string }>();
  const { data, loading, error, reload } = useSessionDetail(sessionId ?? null);

  const signalsTitle = kind === 'booking' ? 'Booking signals' : kind === 'saas' ? 'Lead signals' : 'Store signals';

  return (
    <DashboardLayout>
      <div className="space-y-4">
        <PageHead
          title="Visitor detail"
          sub={data ? `Visitor session, started ${when(data.createdAt)}, last active ${when(data.updatedAt)}.` : 'One visitor session in full.'}
          actions={(
            <>
              <DashButton variant="ghost" onClick={() => navigate('/dashboard/conversations')}>
                <ArrowLeft className="size-4" aria-hidden="true" /> Live chats
              </DashButton>
              {sessionId ? (
                <DashButton onClick={() => navigate(`/dashboard/conversations/${sessionId}`)}>Open chat record</DashButton>
              ) : null}
            </>
          )}
        />

        {loading && !data ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true">
            <Skeleton className="h-32" /><Skeleton className="h-32" /><Skeleton className="h-32" /><Skeleton className="h-32" />
          </div>
        ) : error || !data ? (
          <ErrorBanner message="This visitor session could not load. It may have been deleted under your retention setting." onRetry={reload} />
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard label="Messages" value={String(data.turnCount)} hint="in this session" />
              <StatCard label="How far they got" value={funnelLabel(data.funnelStage, kind)} hint={personaLabel(data.persona)} />
              <StatCard label="Buying intent" value={data.buyingIntentDetected ? 'Yes' : 'Not yet'} hint={data.buyingIntentReason ?? undefined} />
              <StatCard label="Status" value={statusLabel(data.status ?? 'new')} hint={data.owner ? `Assigned to ${data.owner}` : 'Not assigned yet'} />
            </div>

            <div className="grid items-start gap-4 xl:grid-cols-3">
              <Panel padding="sm">
                <PanelHead title="Journey" sub="What happened in this session, in order." />
                {data.timeline && data.timeline.length > 0 ? (
                  <ol className="space-y-3">
                    {data.timeline.map((event) => (
                      <li key={event.id} className="flex gap-3">
                        <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" />
                        <div className="min-w-0">
                          <p className="text-sm font-semibold">{eventTypeLabel(event.eventType)}</p>
                          {event.details ? <p className="break-words text-sm text-muted-foreground">{event.details}</p> : null}
                          <p className="text-xs text-muted-foreground">{when(event.createdAt)}</p>
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="py-3 text-sm text-muted-foreground">
                    No journey events recorded for this session yet. Page-by-page visitor behaviour for everyone is on the Command centre.
                  </p>
                )}
                {data.topics.length > 0 ? (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {data.topics.map((topic) => <Chip key={topic} tone="primary">{topic}</Chip>)}
                  </div>
                ) : null}
              </Panel>

              <Panel padding="sm">
                <PanelHead title="Chat transcript" sub="Exactly what was said." />
                {data.turns.length === 0 ? (
                  <EmptyState icon={<MessageSquare className="size-6" />} title="No messages yet" body="This visitor has not chatted in this session." />
                ) : (
                  <ul className="space-y-3">
                    {data.turns.map((turn, i) => (
                      <li key={i} className="space-y-2">
                        {turn.message ? (
                          <p className="max-w-[85%] rounded-2xl bg-surface-2 px-4 py-2.5 text-sm">{turn.message}</p>
                        ) : null}
                        {turn.response ? (
                          <p className="ms-auto max-w-[85%] rounded-2xl bg-primary px-4 py-2.5 text-sm text-primary-foreground">{turn.response}</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>

              <div className="space-y-4">
                <Panel padding="sm">
                  <PanelHead title="Consent" />
                  <Chip tone="success">Consent-based tracking</Chip>
                  <p className="mt-3 text-sm text-muted-foreground">
                    Visitor tracking only runs where the visitor allowed it on the banner, and page views and chat follow your retention setting.
                  </p>
                  <DashButton variant="secondary" className="mt-3 w-full" onClick={() => navigate('/dashboard/settings')}>
                    Privacy &amp; retention settings
                  </DashButton>
                </Panel>
                <Panel padding="sm">
                  <PanelHead title={signalsTitle} />
                  <dl className="space-y-2 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-muted-foreground">Chatted</dt>
                      <dd><Chip tone={data.turnCount > 0 ? 'success' : 'neutral'}>{data.turnCount > 0 ? 'Yes' : 'No'}</Chip></dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-muted-foreground">Buying intent</dt>
                      <dd><Chip tone={data.buyingIntentDetected ? 'success' : 'neutral'}>{data.buyingIntentDetected ? 'Yes' : 'Not yet'}</Chip></dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-muted-foreground">Stage</dt>
                      <dd className="font-semibold">{funnelLabel(data.funnelStage, kind)}</dd>
                    </div>
                  </dl>
                </Panel>
              </div>
            </div>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
