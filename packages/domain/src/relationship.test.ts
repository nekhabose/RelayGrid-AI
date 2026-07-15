import { describe, it, expect } from 'vitest';
import {
  applyRateObservation,
  applyRelationshipOutcome,
  laneKey,
  newCarrierRelationship,
  newLaneStats,
  summarizeLane,
  summarizeRelationship,
} from './relationship';

describe('carrier relationship memory (§3.2/§36.1)', () => {
  it('folds outcomes into acceptance/falloff/on-time and repeat flags', () => {
    let rel = newCarrierRelationship({ id: 'r1', tenantId: 't1', carrierId: 'c1', now: 'n0' });
    for (const o of ['offered', 'offered', 'accepted', 'booked', 'booked'] as const) {
      rel = applyRelationshipOutcome(rel, o, 'n1');
    }
    rel = applyRelationshipOutcome(rel, 'delivered_on_time', 'n2');
    rel = applyRelationshipOutcome(rel, 'delivered_late', 'n3');
    rel = applyRelationshipOutcome(rel, 'fell_off', 'n4');

    const s = summarizeRelationship(rel);
    expect(s.acceptanceRate).toBe(0.5); // 1 accepted / 2 offered
    expect(s.onTimeRate).toBe(0.5); // 1 on-time / 2 delivered
    expect(s.falloffRate).toBe(0.5); // 1 fell off / 2 booked
    expect(s.repeat).toBe(true); // 2 booked > 1
    expect(rel.version).toBe(9); // 8 outcomes + initial version 1
  });

  it('reports zero rates for a carrier with no history', () => {
    const rel = newCarrierRelationship({ id: 'r2', tenantId: 't1', carrierId: 'c2', now: 'n0' });
    const s = summarizeRelationship(rel);
    expect(s.acceptanceRate).toBe(0);
    expect(s.repeat).toBe(false);
  });
});

describe('lane intelligence graph (§3.2)', () => {
  it('builds a stable lane key regardless of casing/whitespace', () => {
    expect(laneKey(' il ', 'tx', 'Dry_Van')).toBe('IL->TX@dry_van');
  });

  it('aggregates rate observations into a deterministic model', () => {
    let lane = newLaneStats({ tenantId: 't1', originState: 'IL', destState: 'TX', equipment: 'dry_van', now: 'n0' });
    for (const r of [180000, 200000, 190000, 210000, 195000]) {
      lane = applyRateObservation(lane, r, 'n1');
    }
    const s = summarizeLane(lane);
    expect(s.observations).toBe(5);
    expect(s.minCents).toBe(180000);
    expect(s.maxCents).toBe(210000);
    expect(s.avgCents).toBe(195000);
    expect(s.medianCents).toBe(195000);
    expect(s.p25Cents).toBeLessThanOrEqual(s.medianCents);
    expect(s.p75Cents).toBeGreaterThanOrEqual(s.medianCents);
  });

  it('rejects a non-positive rate observation', () => {
    const lane = newLaneStats({ tenantId: 't1', originState: 'IL', destState: 'TX', equipment: 'dry_van', now: 'n0' });
    expect(() => applyRateObservation(lane, 0, 'n1')).toThrow();
  });
});
