import { describe, it, expect } from 'vitest';
import { createLoad, type NewLoadInput } from './load';
import { createCarrier } from './carrier';
import { createAvailability, type NewAvailabilityInput } from './availability';
import { usd } from './primitives';
import type { MatchContext } from './matching';
import { assessLiquidity, buildMatchGraph, recommendRate, type MarketTruck } from './marketplace';
import type { LaneRateSummary } from './relationship';

const NOW = Date.parse('2026-07-14T09:00:00.000Z');

function load(overrides: Partial<NewLoadInput> = {}) {
  return createLoad({
    id: overrides.id ?? 'load-1',
    tenantId: 't1',
    reference: 'REF-1',
    source: 'manual',
    equipment: 'dry_van',
    commodity: 'freight',
    weightLbs: 40000,
    pickup: {
      kind: 'pickup',
      city: 'Chicago',
      state: 'IL',
      location: { lat: 41.85, lng: -87.65 },
      windowStart: '2026-07-15T08:00:00.000Z',
      windowEnd: '2026-07-15T20:00:00.000Z',
    },
    delivery: {
      kind: 'delivery',
      city: 'Dallas',
      state: 'TX',
      location: { lat: 32.78, lng: -96.8 },
      windowStart: '2026-07-17T08:00:00.000Z',
      windowEnd: '2026-07-17T16:00:00.000Z',
    },
    targetRate: usd(1800),
    maxRate: usd(2400),
    createdBy: 'u1',
    now: '2026-07-14T09:00:00.000Z',
    ...overrides,
  });
}

function truck(id: string, overrides: Partial<NewAvailabilityInput> = {}): MarketTruck {
  const carrier = createCarrier({
    id: `carrier-${id}`,
    tenantId: 't1',
    legalName: `Carrier ${id}`,
    mcNumber: '123456',
    equipmentTypes: ['dry_van'],
    operatingStates: ['IL', 'TX'],
    preferred: true,
    createdBy: 'u1',
    now: '2026-07-14T09:00:00.000Z',
  });
  const availability = createAvailability({
    id: `av-${id}`,
    tenantId: 't1',
    carrierId: carrier.id,
    equipment: 'dry_van',
    originCity: 'Chicago',
    originState: 'IL',
    origin: { lat: 41.9, lng: -87.7 },
    availableFrom: '2026-07-14T00:00:00.000Z',
    availableUntil: '2026-07-16T00:00:00.000Z',
    postedAt: '2026-07-14T08:30:00.000Z',
    expiresAt: '2026-07-14T14:00:00.000Z',
    createdBy: 'u1',
    now: '2026-07-14T09:00:00.000Z',
    ...overrides,
  });
  return { carrier, availability };
}

const ctx: MatchContext = { nowMs: NOW, freshnessMaxAgeMs: 4 * 3600 * 1000, maxRiskScore: 0.6 };

describe('shared match graph', () => {
  it('scores load↔truck edges once and ranks both adjacency lists', () => {
    const loads = [load({ id: 'load-1' }), load({ id: 'load-2', reference: 'REF-2' })];
    const trucks = [truck('a'), truck('b')];
    const graph = buildMatchGraph(loads, trucks, ctx);

    expect(graph.stats).toEqual({ loads: 2, trucks: 2, eligibleEdges: 4 });
    expect(graph.loadToTrucks['load-1']).toHaveLength(2);
    expect(graph.truckToLoads['av-a']).toHaveLength(2);
    // Same pair scored identically on both sides of the marketplace.
    const edge = graph.edges.find((e) => e.loadId === 'load-1' && e.availabilityId === 'av-a')!;
    expect(edge.eligible).toBe(true);
    expect(edge.score).toBeGreaterThan(0);
  });

  it('retains ineligible edges with reasons but excludes them from rankings', () => {
    const wrongEquipment = truck('c', { equipment: 'reefer' });
    const graph = buildMatchGraph([load()], [wrongEquipment], ctx);
    expect(graph.stats.eligibleEdges).toBe(0);
    expect(graph.edges[0]!.rejectionReasons.length).toBeGreaterThan(0);
    expect(graph.loadToTrucks['load-1']).toBeUndefined();
  });
});

describe('rate recommendation (§18/§36.2)', () => {
  const laneSummary = (median: number, obs: number): LaneRateSummary => ({
    lane: 'IL->TX@dry_van',
    observations: obs,
    avgCents: median,
    minCents: median - 10000,
    maxCents: median + 10000,
    medianCents: median,
    p25Cents: median - 5000,
    p75Cents: median + 5000,
  });

  it('uses clamped lane history when enough observations exist', () => {
    const rec = recommendRate({ targetRateCents: 180000, maxRateCents: 240000 }, laneSummary(200000, 10));
    expect(rec.basis).toBe('lane_history');
    expect(rec.recommendedCents).toBe(200000);
    expect(rec.confidence).toBeGreaterThan(0.5);
  });

  it('never exceeds the load authority ceiling', () => {
    const rec = recommendRate({ targetRateCents: 180000, maxRateCents: 240000 }, laneSummary(300000, 10));
    expect(rec.recommendedCents).toBe(240000);
    expect(rec.basis).toBe('load_max_clamped');
  });

  it('falls back to the load target with low confidence when history is thin', () => {
    const rec = recommendRate({ targetRateCents: 180000, maxRateCents: 240000 }, laneSummary(200000, 1));
    expect(rec.basis).toBe('load_target');
    expect(rec.recommendedCents).toBe(180000);
    expect(rec.confidence).toBeLessThan(0.5);
  });
});

describe('liquidity controls', () => {
  it('marks tight supply and disables autonomous concessions', () => {
    const a = assessLiquidity({ openLoads: 10, availableTrucks: 3 });
    expect(a.band).toBe('tight');
    expect(a.autoNegotiationAllowed).toBe(false);
  });

  it('marks loose supply and allows autonomy', () => {
    const a = assessLiquidity({ openLoads: 2, availableTrucks: 8 });
    expect(a.band).toBe('loose');
    expect(a.autoNegotiationAllowed).toBe(true);
  });

  it('treats a balanced market as autonomous-friendly', () => {
    const a = assessLiquidity({ openLoads: 4, availableTrucks: 4 });
    expect(a.band).toBe('balanced');
    expect(a.autoNegotiationAllowed).toBe(true);
  });
});
