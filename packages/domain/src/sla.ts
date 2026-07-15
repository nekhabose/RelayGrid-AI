import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';

/**
 * Enterprise SLA & disaster-recovery readiness (spec §33.1 DR/§33.4 / plan
 * Phase 5). Pure, DETERMINISTIC evaluation: given a contracted SLA target and a
 * window of measurements, compute per-objective compliance and the remaining
 * error budget; given DR targets (RPO/RTO/region health) and observations,
 * classify readiness. No model decides whether an SLA is met — an auditor can
 * reproduce every verdict from the numbers.
 */

// --- SLA target + compliance ------------------------------------------------

export interface SlaTarget extends TenantOwned {
  id: string;
  tenantId: string;
  tier: string;
  /** Contracted availability as a fraction, e.g. 0.999 (three nines). */
  uptimeObjective: number;
  /** Contracted p95 API latency ceiling in milliseconds. */
  latencyP95Ms: number;
  /** Contracted support first-response time in minutes. */
  supportResponseMins: number;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface NewSlaTargetInput {
  tenantId: string;
  tier: string;
  uptimeObjective: number;
  latencyP95Ms: number;
  supportResponseMins: number;
  now: string;
}

export function createSlaTarget(input: NewSlaTargetInput): SlaTarget {
  const errors: string[] = [];
  if (input.uptimeObjective <= 0 || input.uptimeObjective >= 1) {
    errors.push('uptimeObjective must be a fraction in (0,1), e.g. 0.999');
  }
  if (input.latencyP95Ms <= 0) errors.push('latencyP95Ms must be positive');
  if (input.supportResponseMins <= 0) errors.push('supportResponseMins must be positive');
  if (errors.length) throw new ValidationError('SLA target failed validation', errors);
  return {
    id: input.tenantId,
    tenantId: input.tenantId,
    tier: input.tier,
    uptimeObjective: input.uptimeObjective,
    latencyP95Ms: input.latencyP95Ms,
    supportResponseMins: input.supportResponseMins,
    createdAt: input.now,
    updatedAt: input.now,
    version: 1,
  };
}

export function updateSlaTarget(existing: SlaTarget, input: NewSlaTargetInput): SlaTarget {
  const next = createSlaTarget(input);
  return { ...next, createdAt: existing.createdAt, updatedAt: input.now, version: existing.version + 1 };
}

export interface SlaMeasurement {
  windowStart: string;
  windowEnd: string;
  /** Observed availability as a fraction (uptime / total). */
  uptimeObserved: number;
  latencyP95Ms: number;
  supportResponseMins: number;
}

export interface ObjectiveResult {
  objective: 'uptime' | 'latency' | 'support_response';
  target: number;
  observed: number;
  met: boolean;
}

export interface SlaComplianceResult {
  tier: string;
  window: { start: string; end: string };
  compliant: boolean;
  objectives: ObjectiveResult[];
  /** Fraction of the uptime error budget consumed (0..1+, >1 means breached). */
  errorBudgetConsumed: number;
  breaches: string[];
}

function round(n: number): number {
  return Number(n.toFixed(4));
}

/** Evaluate a measurement window against the SLA target (spec §33.1). */
export function computeSlaCompliance(
  target: SlaTarget,
  measurement: SlaMeasurement,
): SlaComplianceResult {
  const objectives: ObjectiveResult[] = [
    {
      objective: 'uptime',
      target: target.uptimeObjective,
      observed: round(measurement.uptimeObserved),
      met: measurement.uptimeObserved >= target.uptimeObjective,
    },
    {
      objective: 'latency',
      target: target.latencyP95Ms,
      observed: measurement.latencyP95Ms,
      // Lower is better: observed p95 must not exceed the ceiling.
      met: measurement.latencyP95Ms <= target.latencyP95Ms,
    },
    {
      objective: 'support_response',
      target: target.supportResponseMins,
      observed: measurement.supportResponseMins,
      met: measurement.supportResponseMins <= target.supportResponseMins,
    },
  ];

  const allowedDowntime = 1 - target.uptimeObjective;
  const observedDowntime = Math.max(0, 1 - measurement.uptimeObserved);
  const errorBudgetConsumed = allowedDowntime > 0 ? round(observedDowntime / allowedDowntime) : 0;

  const breaches = objectives.filter((o) => !o.met).map((o) => `${o.objective} breached: ${o.observed} vs ${o.target}`);

  return {
    tier: target.tier,
    window: { start: measurement.windowStart, end: measurement.windowEnd },
    compliant: breaches.length === 0,
    objectives,
    errorBudgetConsumed,
    breaches,
  };
}

// --- Disaster-recovery readiness (§33.4) -----------------------------------

export interface DrTarget {
  /** Recovery Point Objective — max tolerable data loss, minutes. */
  rpoMinutes: number;
  /** Recovery Time Objective — max tolerable restore time, minutes. */
  rtoMinutes: number;
  /** Minimum healthy regions for multi-region resilience. */
  minHealthyRegions: number;
}

export interface DrObservation {
  /** Replication lag to the standby region, minutes (drives RPO). */
  replicationLagMinutes: number;
  /** Measured restore time from the last failover drill, minutes (drives RTO). */
  measuredRtoMinutes: number;
  healthyRegions: string[];
  /** Age of the last successful DR drill, days. */
  lastDrillAgeDays: number;
}

export type DrReadinessLevel = 'ready' | 'degraded' | 'not_ready';

export interface DrReadinessResult {
  level: DrReadinessLevel;
  rpoMet: boolean;
  rtoMet: boolean;
  regionsMet: boolean;
  /** A drill older than 90 days is stale (hygiene, not a hard failure). */
  drillStale: boolean;
  reasons: string[];
}

/**
 * Classify DR readiness (spec §33.4). A blown RPO/RTO or too few healthy regions
 * is `not_ready`; a stale drill alone is `degraded`; everything green is `ready`.
 */
export function assessDrReadiness(target: DrTarget, obs: DrObservation): DrReadinessResult {
  const rpoMet = obs.replicationLagMinutes <= target.rpoMinutes;
  const rtoMet = obs.measuredRtoMinutes <= target.rtoMinutes;
  const regionsMet = obs.healthyRegions.length >= target.minHealthyRegions;
  const drillStale = obs.lastDrillAgeDays > 90;

  const reasons: string[] = [];
  if (!rpoMet) reasons.push(`RPO breached: lag ${obs.replicationLagMinutes}m > ${target.rpoMinutes}m`);
  if (!rtoMet) reasons.push(`RTO breached: restore ${obs.measuredRtoMinutes}m > ${target.rtoMinutes}m`);
  if (!regionsMet) reasons.push(`only ${obs.healthyRegions.length}/${target.minHealthyRegions} healthy regions`);
  if (drillStale) reasons.push(`last DR drill ${obs.lastDrillAgeDays}d ago (>90d)`);

  let level: DrReadinessLevel;
  if (!rpoMet || !rtoMet || !regionsMet) level = 'not_ready';
  else if (drillStale) level = 'degraded';
  else level = 'ready';

  return { level, rpoMet, rtoMet, regionsMet, drillStale, reasons };
}
