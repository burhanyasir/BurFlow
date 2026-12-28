export type ButtonEventType = 'shown' | 'clicked' | 'ignored' | 'conversion';

export interface ButtonEvent {
  type: ButtonEventType;
  // Tenant that produced the event (dash1632). Absent on legacy /
  // tenant-less recordings — such events are never attributed to a
  // tenant in a scoped snapshot.
  tenantId?: string;
  sessionId?: string;
  turnNumber?: number;
  buttonId: string;
  label: string;
  category?: string;
  timestamp: number;
}

export class ButtonTelemetry {
  private events: ButtonEvent[] = [];
  private max = 10000;
  // Retained / evicted counts per bucket (dash1653). A bucket is one
  // tenantId; untagged legacy events share the '' bucket so they can
  // neither evict a tenant nor be evicted by one.
  private retainedByBucket = new Map<string, number>();
  private evictedByBucket = new Map<string, number>();

  private static bucketOf(e: ButtonEvent): string {
    return e.tenantId ?? '';
  }

  record(e: ButtonEvent) {
    this.events.push(e);
    const bucket = ButtonTelemetry.bucketOf(e);
    this.retainedByBucket.set(bucket, (this.retainedByBucket.get(bucket) ?? 0) + 1);
    if (this.events.length > this.max) this.evictOne();
  }

  // Fair-share eviction (dash1653, sup1632 residual): the old global
  // FIFO ring let one busy tenant's >10k events evict every other
  // tenant's history, so a quiet tenant's dashboard showed zero CTA
  // activity it really had. Evict the oldest event of a largest
  // bucket instead — a flooding tenant evicts its own oldest, busy
  // tenants converge to an equal share, and a lone tenant still gets
  // the full ring. Ties go to the bucket holding the oldest event,
  // which keeps single-bucket behaviour plain FIFO.
  private evictOne() {
    let largest = 0;
    for (const count of this.retainedByBucket.values()) {
      if (count > largest) largest = count;
    }
    const idx = this.events.findIndex(
      e => (this.retainedByBucket.get(ButtonTelemetry.bucketOf(e)) ?? 0) === largest,
    );
    if (idx < 0) return;
    const [removed] = this.events.splice(idx, 1);
    const bucket = ButtonTelemetry.bucketOf(removed);
    const retained = (this.retainedByBucket.get(bucket) ?? 1) - 1;
    if (retained > 0) this.retainedByBucket.set(bucket, retained);
    else this.retainedByBucket.delete(bucket);
    this.evictedByBucket.set(bucket, (this.evictedByBucket.get(bucket) ?? 0) + 1);
  }

  recordShown(buttonId: string, label: string, category?: string, sessionId?: string, turnNumber?: number, tenantId?: string) {
    this.record({ type: 'shown', buttonId, label, category, sessionId, turnNumber, tenantId, timestamp: Date.now() });
  }

  recordClicked(buttonId: string, label: string, category?: string, sessionId?: string, turnNumber?: number, tenantId?: string) {
    this.record({ type: 'clicked', buttonId, label, category, sessionId, turnNumber, tenantId, timestamp: Date.now() });
  }

  recordIgnored(buttonId: string, label: string, category?: string, sessionId?: string, turnNumber?: number, tenantId?: string) {
    this.record({ type: 'ignored', buttonId, label, category, sessionId, turnNumber, tenantId, timestamp: Date.now() });
  }

  recordConversionAfterClick(buttonId: string, label: string, category?: string, sessionId?: string, turnNumber?: number, tenantId?: string) {
    this.record({ type: 'conversion', buttonId, label, category, sessionId, turnNumber, tenantId, timestamp: Date.now() });
  }

  // With a tenantId, only that tenant's tagged events count
  // (dash1632); untagged legacy events are excluded rather than
  // attributed. Without one, the historical global snapshot.
  snapshot(tenantId?: string) {
    const events = tenantId ? this.events.filter(e => e.tenantId === tenantId) : this.events;
    const shown = events.filter(e => e.type === 'shown');
    const clicked = events.filter(e => e.type === 'clicked');
    const ignored = events.filter(e => e.type === 'ignored');
    const conversions = events.filter(e => e.type === 'conversion');

    const byButton: Record<string, { shown: number; clicked: number; ignored: number; conversion: number; ctr: number; conversionAfterClick: number }> = {};
    for (const s of shown) {
      const id = s.buttonId;
      if (!byButton[id]) byButton[id] = { shown: 0, clicked: 0, ignored: 0, conversion: 0, ctr: 0, conversionAfterClick: 0 };
      byButton[id].shown++;
    }
    for (const c of clicked) {
      const id = c.buttonId;
      if (!byButton[id]) byButton[id] = { shown: 0, clicked: 0, ignored: 0, conversion: 0, ctr: 0, conversionAfterClick: 0 };
      byButton[id].clicked++;
    }
    for (const ig of ignored) {
      const id = ig.buttonId;
      if (!byButton[id]) byButton[id] = { shown: 0, clicked: 0, ignored: 0, conversion: 0, ctr: 0, conversionAfterClick: 0 };
      byButton[id].ignored++;
    }
    for (const c of conversions) {
      const id = c.buttonId;
      if (!byButton[id]) byButton[id] = { shown: 0, clicked: 0, ignored: 0, conversion: 0, ctr: 0, conversionAfterClick: 0 };
      byButton[id].conversion++;
    }
    for (const k of Object.keys(byButton)) {
      const rec = byButton[k];
      rec.ctr = rec.shown > 0 ? Math.round((rec.clicked / rec.shown) * 10000) / 100 : 0;
      rec.conversionAfterClick = rec.clicked > 0 ? Math.round((rec.conversion / rec.clicked) * 10000) / 100 : 0;
    }

    // How many of this scope's events the ring has evicted since
    // start/reset (dash1653): totalEvents/byButton describe the
    // retained window only, so a truncated window must be labelled,
    // never passed off as the tenant's complete history.
    const evictedEvents = tenantId
      ? (this.evictedByBucket.get(tenantId) ?? 0)
      : [...this.evictedByBucket.values()].reduce((sum, n) => sum + n, 0);
    return { totalEvents: events.length, evictedEvents, byButton };
  }

  recent(count = 50) { return this.events.slice(-count); }

  reset() {
    this.events = [];
    this.retainedByBucket.clear();
    this.evictedByBucket.clear();
  }
}

// Export a singleton for in-process telemetry collection. For production integrate with real telemetry backend.
export const buttonTelemetry = new ButtonTelemetry();
