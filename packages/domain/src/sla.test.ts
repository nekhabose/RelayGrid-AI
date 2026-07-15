import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import {
  assessDrReadiness,
  computeSlaCompliance,
  createSlaTarget,
  updateSlaTarget,
} from './sla';

const NOW = '2026-07-15T00:00:00.000Z';

function target() {
  return createSlaTarget({
    tenantId: 't1',
    tier: 'enterprise',
    uptimeObjective: 0.999,
    latencyP95Ms: 500,
    supportResponseMins: 30,
    now: NOW,
  });
}

describe('SLA target + compliance (§33.1)', () => {
  it('rejects an out-of-range uptime objective', () => {
    expect(() =>
      createSlaTarget({ tenantId: 't1', tier: 'x', uptimeObjective: 1.5, latencyP95Ms: 500, supportResponseMins: 30, now: NOW }),
    ).toThrow(ValidationError);
  });

  it('reports full compliance and remaining error budget when all objectives are met', () => {
    const r = computeSlaCompliance(target(), {
      windowStart: NOW,
      windowEnd: '2026-08-15T00:00:00.000Z',
      uptimeObserved: 0.9995,
      latencyP95Ms: 420,
      supportResponseMins: 20,
    });
    expect(r.compliant).toBe(true);
    expect(r.breaches).toEqual([]);
    // Allowed downtime 0.001; observed 0.0005 → half the budget consumed.
    expect(r.errorBudgetConsumed).toBe(0.5);
  });

  it('flags breaches on uptime and latency and reports budget over 1', () => {
    const r = computeSlaCompliance(target(), {
      windowStart: NOW,
      windowEnd: '2026-08-15T00:00:00.000Z',
      uptimeObserved: 0.99, // below 0.999
      latencyP95Ms: 800, // above 500
      supportResponseMins: 15,
    });
    expect(r.compliant).toBe(false);
    expect(r.breaches).toHaveLength(2);
    expect(r.errorBudgetConsumed).toBeGreaterThan(1);
    expect(r.objectives.find((o) => o.objective === 'support_response')?.met).toBe(true);
  });

  it('bumps version on update', () => {
    const updated = updateSlaTarget(target(), {
      tenantId: 't1', tier: 'enterprise_plus', uptimeObjective: 0.9995, latencyP95Ms: 400, supportResponseMins: 15, now: '2026-07-16T00:00:00.000Z',
    });
    expect(updated.version).toBe(2);
    expect(updated.tier).toBe('enterprise_plus');
    expect(updated.createdAt).toBe(NOW);
  });
});

describe('DR readiness (§33.4)', () => {
  const drTarget = { rpoMinutes: 5, rtoMinutes: 60, minHealthyRegions: 2 };

  it('is ready when RPO/RTO/regions are met and the drill is fresh', () => {
    const r = assessDrReadiness(drTarget, {
      replicationLagMinutes: 2,
      measuredRtoMinutes: 40,
      healthyRegions: ['us-east-1', 'us-west-2'],
      lastDrillAgeDays: 20,
    });
    expect(r.level).toBe('ready');
    expect(r.reasons).toEqual([]);
  });

  it('is degraded when only the drill is stale', () => {
    const r = assessDrReadiness(drTarget, {
      replicationLagMinutes: 2,
      measuredRtoMinutes: 40,
      healthyRegions: ['us-east-1', 'us-west-2'],
      lastDrillAgeDays: 120,
    });
    expect(r.level).toBe('degraded');
    expect(r.drillStale).toBe(true);
  });

  it('is not_ready when RPO is blown or regions are insufficient', () => {
    const r = assessDrReadiness(drTarget, {
      replicationLagMinutes: 15, // > 5
      measuredRtoMinutes: 40,
      healthyRegions: ['us-east-1'], // < 2
      lastDrillAgeDays: 10,
    });
    expect(r.level).toBe('not_ready');
    expect(r.rpoMet).toBe(false);
    expect(r.regionsMet).toBe(false);
    expect(r.reasons.length).toBe(2);
  });
});
