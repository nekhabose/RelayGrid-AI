import type { AuditRecord } from '@relaygrid/contracts';

/**
 * Advanced audit & compliance reporting (spec §8.6 / plan Phase 5). Pure,
 * DETERMINISTIC aggregation over the immutable audit log — the same records the
 * dashboard browses, rolled up into the compliance surface an enterprise
 * customer's auditor needs: who did what, how often authorization was denied,
 * how much of the activity was autonomous, and which patterns look anomalous.
 * Nothing here writes; a report is a function of the records and a time window.
 */

/** Audit actions that touch money / rates (§18.5) — highlighted for auditors. */
export const FINANCIAL_ACTIONS = new Set([
  'negotiation.decide',
  'offer.send',
  'offer.counter',
  'booking.confirm',
  'rate.approve',
  'marketplace.rate_recommend',
  'email.process',
  'message.send',
]);

/** Audit actions that mutate the authoritative state of a load/shipment/booking. */
export const STATE_CHANGE_ACTIONS = new Set([
  'load.create',
  'load.revise',
  'load.transition',
  'booking.confirm',
  'shipment.track',
  'shipment.exception',
  'driver.assign',
  'recovery.recover',
  'fraud.decide',
]);

export interface ReportWindow {
  /** Inclusive ISO-8601 lower bound (optional). */
  from?: string | null;
  /** Exclusive ISO-8601 upper bound (optional). */
  to?: string | null;
}

export interface ActorActivity {
  actorId: string;
  actorType: AuditRecord['actorType'];
  total: number;
  denied: number;
}

export interface ComplianceReport {
  window: ReportWindow;
  total: number;
  byOutcome: Record<AuditRecord['outcome'], number>;
  byAction: Record<string, number>;
  byActorType: Record<AuditRecord['actorType'], number>;
  /** Actors sorted by activity, most active first (capped by `topActors`). */
  topActors: ActorActivity[];
  denialRate: number;
  financialActions: number;
  stateChanges: number;
  autonomousActions: number;
  humanActions: number;
}

function inWindow(record: AuditRecord, window: ReportWindow): boolean {
  if (window.from && record.occurredAt < window.from) return false;
  if (window.to && record.occurredAt >= window.to) return false;
  return true;
}

function round(n: number): number {
  return Number(n.toFixed(4));
}

/** Build the compliance report for `records` within `window`. */
export function buildComplianceReport(
  records: readonly AuditRecord[],
  options: { window?: ReportWindow; topActors?: number } = {},
): ComplianceReport {
  const window = options.window ?? {};
  const topN = options.topActors ?? 10;
  const rows = records.filter((r) => inWindow(r, window));

  const byOutcome: Record<AuditRecord['outcome'], number> = { success: 0, failure: 0, denied: 0 };
  const byActorType: Record<AuditRecord['actorType'], number> = { user: 0, system: 0, agent: 0 };
  const byAction: Record<string, number> = {};
  const actors = new Map<string, ActorActivity>();
  let financialActions = 0;
  let stateChanges = 0;

  for (const r of rows) {
    byOutcome[r.outcome] += 1;
    byActorType[r.actorType] += 1;
    byAction[r.action] = (byAction[r.action] ?? 0) + 1;
    if (FINANCIAL_ACTIONS.has(r.action)) financialActions += 1;
    if (STATE_CHANGE_ACTIONS.has(r.action)) stateChanges += 1;

    const key = `${r.actorType}:${r.actorId}`;
    const a = actors.get(key) ?? { actorId: r.actorId, actorType: r.actorType, total: 0, denied: 0 };
    a.total += 1;
    if (r.outcome === 'denied') a.denied += 1;
    actors.set(key, a);
  }

  const topActors = [...actors.values()]
    .sort((a, b) => b.total - a.total || a.actorId.localeCompare(b.actorId))
    .slice(0, topN);

  return {
    window,
    total: rows.length,
    byOutcome,
    byAction,
    byActorType,
    topActors,
    denialRate: rows.length ? round(byOutcome.denied / rows.length) : 0,
    financialActions,
    stateChanges,
    autonomousActions: byActorType.system + byActorType.agent,
    humanActions: byActorType.user,
  };
}

// --- Anomaly detection ------------------------------------------------------

export type AuditAnomalyKind =
  | 'denial_spike'
  | 'repeated_denials'
  | 'autonomous_financial_surge';

export interface AuditAnomaly {
  kind: AuditAnomalyKind;
  severity: 'low' | 'medium' | 'high';
  subject: string;
  detail: string;
  count: number;
}

export interface AnomalyThresholds {
  /** Overall denial rate above this flags a spike (default 0.2). */
  denialRate: number;
  /** Denials by a single actor above this flags repeated denials (default 5). */
  actorDenials: number;
  /** Autonomous financial actions above this flags a surge (default 25). */
  autonomousFinancial: number;
}

const DEFAULT_THRESHOLDS: AnomalyThresholds = {
  denialRate: 0.2,
  actorDenials: 5,
  autonomousFinancial: 25,
};

/**
 * Flag deterministic audit anomalies (§8.6). Thresholds are explicit and
 * tunable; every flag is reproducible from the same records — no probabilistic
 * scoring, so an auditor can always explain why something was surfaced.
 */
export function detectAuditAnomalies(
  records: readonly AuditRecord[],
  options: { window?: ReportWindow; thresholds?: Partial<AnomalyThresholds> } = {},
): AuditAnomaly[] {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...options.thresholds };
  const report = buildComplianceReport(records, { window: options.window, topActors: 1000 });
  const anomalies: AuditAnomaly[] = [];

  if (report.total > 0 && report.denialRate > thresholds.denialRate) {
    anomalies.push({
      kind: 'denial_spike',
      severity: report.denialRate > thresholds.denialRate * 2 ? 'high' : 'medium',
      subject: 'tenant',
      detail: `denial rate ${report.denialRate} exceeds ${thresholds.denialRate}`,
      count: report.byOutcome.denied,
    });
  }

  for (const actor of report.topActors) {
    if (actor.denied > thresholds.actorDenials) {
      anomalies.push({
        kind: 'repeated_denials',
        severity: actor.denied > thresholds.actorDenials * 2 ? 'high' : 'medium',
        subject: `${actor.actorType}:${actor.actorId}`,
        detail: `${actor.denied} denied actions`,
        count: actor.denied,
      });
    }
  }

  const rows = records.filter((r) => inWindow(r, options.window ?? {}));
  const autonomousFinancial = rows.filter(
    (r) => (r.actorType === 'agent' || r.actorType === 'system') && FINANCIAL_ACTIONS.has(r.action),
  ).length;
  if (autonomousFinancial > thresholds.autonomousFinancial) {
    anomalies.push({
      kind: 'autonomous_financial_surge',
      severity: 'high',
      subject: 'autonomous_agents',
      detail: `${autonomousFinancial} autonomous financial actions exceed ${thresholds.autonomousFinancial}`,
      count: autonomousFinancial,
    });
  }

  return anomalies;
}
