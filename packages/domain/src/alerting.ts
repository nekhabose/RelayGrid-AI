/**
 * Alerting rules (Phase G5 — on-call). Pure, DETERMINISTIC evaluation of a metric
 * snapshot against a rule set: given the RED + business KPIs RelayGrid exports at
 * `/metrics` (Phase G4), decide which alerts are firing and at what severity. The
 * on-call runbook (`RUNBOOKS.md`) links each rule id to a response. Keeping evaluation
 * pure lets the same rules drive a live Alertmanager scrape *and* a headless test that
 * proves a breach pages — the alert path is provable without a monitoring stack.
 */

export type AlertSeverity = 'page' | 'warn' | 'info';
export type Comparator = 'gt' | 'gte' | 'lt' | 'lte';

export interface AlertRule {
  id: string;
  /** Metric key in the snapshot (matches the `/metrics` registry name). */
  metric: string;
  comparator: Comparator;
  threshold: number;
  severity: AlertSeverity;
  description: string;
  /** Runbook anchor an on-call engineer opens when this fires. */
  runbook: string;
}

/** A flat metric snapshot — the shape a Prometheus scrape reduces to per instant. */
export type MetricSnapshot = Record<string, number>;

export interface FiringAlert {
  rule: AlertRule;
  observed: number;
  firing: boolean;
}

function breached(comparator: Comparator, observed: number, threshold: number): boolean {
  switch (comparator) {
    case 'gt':
      return observed > threshold;
    case 'gte':
      return observed >= threshold;
    case 'lt':
      return observed < threshold;
    case 'lte':
      return observed <= threshold;
  }
}

/**
 * Evaluate every rule against the snapshot. A rule whose metric is absent from the
 * snapshot is treated as not firing (no data ≠ breach — avoids paging on a metric that
 * simply hasn't been scraped yet). Returns only the firing alerts, most-severe first.
 */
export function evaluateAlerts(rules: AlertRule[], snapshot: MetricSnapshot): FiringAlert[] {
  const severityRank: Record<AlertSeverity, number> = { page: 0, warn: 1, info: 2 };
  return rules
    .map((rule) => {
      const observed = snapshot[rule.metric];
      const firing = observed !== undefined && breached(rule.comparator, observed, rule.threshold);
      return { rule, observed: observed ?? Number.NaN, firing };
    })
    .filter((a) => a.firing)
    .sort((a, b) => severityRank[a.rule.severity] - severityRank[b.rule.severity]);
}

/**
 * RelayGrid's default alert rules (spec §35/§36 SLOs + §34 scale). Metric keys match the
 * `/metrics` registry. `error_rate` and `p95_latency_ms` are the SLO guards; the KPIs
 * catch a silent stall (no bookings) or a fraud spike.
 */
export const DEFAULT_ALERT_RULES: AlertRule[] = [
  {
    id: 'api-error-rate-high',
    metric: 'error_rate',
    comparator: 'gt',
    threshold: 0.05,
    severity: 'page',
    description: 'API error rate above 5% — user-facing failures',
    runbook: 'RUNBOOKS.md#high-error-rate',
  },
  {
    id: 'api-latency-slo-breach',
    metric: 'p95_latency_ms',
    comparator: 'gt',
    threshold: 500,
    severity: 'page',
    description: 'API p95 latency above the 500ms §34.2 write SLO',
    runbook: 'RUNBOOKS.md#latency-slo-breach',
  },
  {
    id: 'outbox-backlog-growing',
    metric: 'outbox_pending',
    comparator: 'gt',
    threshold: 1000,
    severity: 'warn',
    description: 'Transactional outbox backlog above 1000 — relay may be stalled',
    runbook: 'RUNBOOKS.md#outbox-backlog',
  },
  {
    id: 'outbox-dead-letters',
    metric: 'outbox_dead_letters',
    comparator: 'gt',
    threshold: 0,
    severity: 'warn',
    description: 'Poison events dead-lettered from the outbox relay',
    runbook: 'RUNBOOKS.md#outbox-dead-letters',
  },
  {
    id: 'ai-hallucination-rate',
    metric: 'ai_hallucination_rate',
    comparator: 'gt',
    threshold: 0.1,
    severity: 'warn',
    description: 'AI structured-output failure rate above 10% — model/provider degraded',
    runbook: 'RUNBOOKS.md#ai-degraded',
  },
  {
    id: 'fraud-block-spike',
    metric: 'fraud_blocks_per_min',
    comparator: 'gt',
    threshold: 20,
    severity: 'warn',
    description: 'Fraud blocks spiking — possible attack or upstream feed error',
    runbook: 'RUNBOOKS.md#fraud-spike',
  },
  {
    id: 'db-unreachable',
    metric: 'db_up',
    comparator: 'lt',
    threshold: 1,
    severity: 'page',
    description: 'Database readiness probe failing — instance should be drained',
    runbook: 'RUNBOOKS.md#database-unreachable',
  },
];
