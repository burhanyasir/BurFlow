import { type HTMLAttributes, useMemo } from 'react';
import { DashboardActivityPanel, type ActivityItem } from '../DashboardActivityPanel';
import { MessageSquare, AlertCircle, TrendingUp, UserCheck } from 'lucide-react';
import { intentLabel, type BusinessKind } from '../../../lib/business-kind-core';
import { funnelLabel } from '../../../types/conversation-intelligence';

export interface SessionBrief {
  sessionId: string;
  persona: string;
  funnelStage: string;
  buyingIntentDetected: boolean;
  createdAt: string;
  stateMachine: string;
}

export interface DashboardActivityTimelineSectionProps extends HTMLAttributes<HTMLDivElement> {
  sessions: SessionBrief[];
  /** Owner wording kind; defaults to unknown (legacy buying words). */
  kind?: BusinessKind;
  loading?: boolean;
  empty?: boolean;
  maxItems?: number;
  onSessionClick?: (sessionId: string) => void;
  onViewAll?: () => void;
}

export function DashboardActivityTimelineSection({
  sessions, kind = 'unknown', loading, empty, maxItems = 5, onSessionClick, onViewAll, className, ...props
}: DashboardActivityTimelineSectionProps) {
  const items: ActivityItem[] = useMemo(() => {
    const personaIcon = (p: string) => {
      const map: Record<string, typeof MessageSquare> = {
        developer: MessageSquare,
        enterprise: UserCheck,
        startup: TrendingUp,
        ecommerce: AlertCircle,
      };
      const Icon = map[p] || MessageSquare;
      return <Icon className="h-3.5 w-3.5" />;
    };
    return sessions.slice(0, maxItems).map((s) => ({
      id: s.sessionId,
      icon: personaIcon(s.persona),
      title: `${s.persona} — ${funnelLabel(s.funnelStage, kind)}`,
      description: s.buyingIntentDetected ? `${intentLabel(kind)} detected` : undefined,
      timestamp: s.createdAt,
      onClick: onSessionClick ? () => onSessionClick(s.sessionId) : undefined,
      variant: s.buyingIntentDetected ? 'success' as const : 'default' as const,
    }));
  }, [sessions, kind, maxItems, onSessionClick]);

  return (
    <DashboardActivityPanel
      title="Recent Activity"
      items={items}
      loading={loading}
      maxItems={maxItems}
      onViewAll={onViewAll}
      emptyState={empty ? (
        <div className="flex h-24 items-center justify-center">
          <p className="text-sm text-muted-foreground">No recent conversations</p>
        </div>
      ) : undefined}
      className={className}
      {...props}
    />
  );
}
