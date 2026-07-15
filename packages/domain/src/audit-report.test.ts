import { describe, it, expect } from 'vitest';
import type { AuditRecord } from '@relaygrid/contracts';
import { buildComplianceReport, detectAuditAnomalies } from './audit-report';

let seq = 0;
function rec(over: Partial<AuditRecord>): AuditRecord {
  seq += 1;
  return {
    id: `a${seq}`,
    tenantId: 't1',
    correlationId: 'c1',
    actorId: 'u1',
    actorType: 'user',
    action: 'load.create',
    resourceType: 'load',
    resourceId: 'l1',
    outcome: 'success',
    reason: null,
    metadata: {},
    occurredAt: '2026-07-15T10:00:00.000Z',
    ...over,
  };
}

describe('compliance report (§8.6)', () => {
  it('aggregates outcomes, actions, actor types and derived rates', () => {
    const records = [
      rec({ action: 'load.create', actorType: 'user' }),
      rec({ action: 'booking.confirm', actorType: 'agent' }),
      rec({ action: 'negotiation.decide', actorType: 'agent' }),
      rec({ action: 'ping.read', actorType: 'user', outcome: 'denied' }),
    ];
    const report = buildComplianceReport(records);
    expect(report.total).toBe(4);
    expect(report.byOutcome).toEqual({ success: 3, failure: 0, denied: 1 });
    expect(report.byActorType).toEqual({ user: 2, system: 0, agent: 2 });
    expect(report.denialRate).toBe(0.25);
    expect(report.autonomousActions).toBe(2);
    expect(report.humanActions).toBe(2);
    // booking.confirm + negotiation.decide are financial; booking.confirm is also a state change.
    expect(report.financialActions).toBe(2);
    expect(report.stateChanges).toBe(2); // load.create + booking.confirm
  });

  it('filters to the requested time window', () => {
    const records = [
      rec({ occurredAt: '2026-07-14T10:00:00.000Z' }),
      rec({ occurredAt: '2026-07-15T10:00:00.000Z' }),
      rec({ occurredAt: '2026-07-16T10:00:00.000Z' }),
    ];
    const report = buildComplianceReport(records, {
      window: { from: '2026-07-15T00:00:00.000Z', to: '2026-07-16T00:00:00.000Z' },
    });
    expect(report.total).toBe(1);
  });

  it('ranks top actors by activity', () => {
    const records = [
      ...Array.from({ length: 3 }, () => rec({ actorId: 'busy' })),
      rec({ actorId: 'quiet' }),
    ];
    const report = buildComplianceReport(records, { topActors: 1 });
    expect(report.topActors).toHaveLength(1);
    expect(report.topActors[0].actorId).toBe('busy');
    expect(report.topActors[0].total).toBe(3);
  });
});

describe('audit anomaly detection (§8.6)', () => {
  it('flags a denial spike above the threshold', () => {
    const records = [
      rec({ outcome: 'denied' }),
      rec({ outcome: 'denied' }),
      rec({ outcome: 'success' }),
    ];
    const anomalies = detectAuditAnomalies(records);
    expect(anomalies.some((a) => a.kind === 'denial_spike')).toBe(true);
  });

  it('flags repeated denials by one actor', () => {
    const records = Array.from({ length: 6 }, () => rec({ actorId: 'attacker', outcome: 'denied' }));
    const anomalies = detectAuditAnomalies(records);
    const repeated = anomalies.find((a) => a.kind === 'repeated_denials');
    expect(repeated?.subject).toBe('user:attacker');
    expect(repeated?.count).toBe(6);
  });

  it('flags an autonomous financial-action surge', () => {
    const records = Array.from({ length: 30 }, () =>
      rec({ actorType: 'agent', action: 'offer.send' }),
    );
    const anomalies = detectAuditAnomalies(records, { thresholds: { autonomousFinancial: 25 } });
    expect(anomalies.some((a) => a.kind === 'autonomous_financial_surge')).toBe(true);
  });

  it('returns nothing for clean, low-volume activity', () => {
    const records = [rec({}), rec({ actorType: 'agent', action: 'offer.send' })];
    expect(detectAuditAnomalies(records)).toEqual([]);
  });
});
