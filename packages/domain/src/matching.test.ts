import { describe, it, expect } from 'vitest';
import { createLoad, type Load } from './load';
import { createCarrier, type Carrier } from './carrier';
import { createAvailability, type TruckAvailability } from './availability';
import { hardConstraintReasons, rankMatches, type MatchContext } from './matching';
import { usd } from './primitives';

const NOW = Date.parse('2026-07-14T09:00:00.000Z');

function load(): Load {
  return createLoad({
    id: 'load-1',
    tenantId: 'tenant-a',
    reference: 'REF-1',
    source: 'manual',
    equipment: 'dry_van',
    commodity: 'freight',
    weightLbs: 40_000,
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
    createdBy: 'u',
    now: '2026-07-14T00:00:00.000Z',
  });
}

function carrier(overrides: Partial<Parameters<typeof createCarrier>[0]> = {}): Carrier {
  return createCarrier({
    id: 'carrier-1',
    tenantId: 'tenant-a',
    legalName: 'Acme Trucking',
    mcNumber: '123456',
    equipmentTypes: ['dry_van'],
    operatingStates: ['IL', 'TX'],
    createdBy: 'u',
    now: '2026-07-14T00:00:00.000Z',
    ...overrides,
  });
}

function availability(overrides: Partial<Parameters<typeof createAvailability>[0]> = {}): TruckAvailability {
  return createAvailability({
    id: 'av-1',
    tenantId: 'tenant-a',
    carrierId: 'carrier-1',
    equipment: 'dry_van',
    originCity: 'Chicago',
    originState: 'IL',
    origin: { lat: 41.9, lng: -87.7 },
    availableFrom: '2026-07-14T00:00:00.000Z',
    availableUntil: '2026-07-16T00:00:00.000Z',
    postedAt: '2026-07-14T08:00:00.000Z',
    expiresAt: '2026-07-15T08:00:00.000Z',
    ...overrides,
  });
}

const ctx: MatchContext = { nowMs: NOW, freshnessMaxAgeMs: 4 * 3600_000, maxRiskScore: 0.6 };

describe('hard constraints (§13.2)', () => {
  it('accepts a compatible, fresh, in-region carrier', () => {
    expect(hardConstraintReasons(load(), { carrier: carrier(), availability: availability() }, ctx)).toHaveLength(0);
  });

  it('rejects equipment mismatch', () => {
    const reasons = hardConstraintReasons(
      load(),
      { carrier: carrier({ equipmentTypes: ['reefer'] }), availability: availability({ equipment: 'reefer' }) },
      ctx,
    );
    expect(reasons.join(' ')).toMatch(/equipment/);
  });

  it('rejects blocked carriers', () => {
    const reasons = hardConstraintReasons(load(), { carrier: carrier({ blocked: true }), availability: availability() }, ctx);
    expect(reasons).toContain('carrier is blocked');
  });

  it('rejects carriers not operating in the pickup state', () => {
    const reasons = hardConstraintReasons(load(), { carrier: carrier({ operatingStates: ['CA'] }), availability: availability() }, ctx);
    expect(reasons.join(' ')).toMatch(/does not operate in pickup state IL/);
  });

  it('rejects stale availability', () => {
    const stale = availability({ postedAt: '2026-07-14T00:00:00.000Z' }); // 9h old > 4h max
    const reasons = hardConstraintReasons(load(), { carrier: carrier(), availability: stale }, ctx);
    expect(reasons.join(' ')).toMatch(/availability not usable/);
  });

  it('rejects carriers over the risk threshold', () => {
    const reasons = hardConstraintReasons(load(), { carrier: carrier({ riskScore: 0.9 }), availability: availability() }, ctx);
    expect(reasons).toContain('carrier risk exceeds threshold');
  });
});

describe('ranking & output (§13.4)', () => {
  it('ranks eligible above ineligible and preferred above non-preferred', () => {
    const candidates = [
      { carrier: carrier({ id: 'c-bad', blocked: true }), availability: availability({ id: 'a-bad', carrierId: 'c-bad' }) },
      { carrier: carrier({ id: 'c-plain', preferred: false }), availability: availability({ id: 'a-plain', carrierId: 'c-plain' }) },
      { carrier: carrier({ id: 'c-pref', preferred: true }), availability: availability({ id: 'a-pref', carrierId: 'c-pref' }) },
    ];
    const results = rankMatches(load(), candidates, ctx);
    expect(results[0]!.rank).toBe(1);
    expect(results[0]!.carrierId).toBe('c-pref');
    expect(results[0]!.eligible).toBe(true);
    // The blocked carrier sorts last and is ineligible with reasons.
    const last = results[results.length - 1]!;
    expect(last.carrierId).toBe('c-bad');
    expect(last.eligible).toBe(false);
    expect(last.rejectionReasons.length).toBeGreaterThan(0);
  });

  it('produces the full §13.4 output shape for an eligible match', () => {
    const results = rankMatches(load(), [{ carrier: carrier(), availability: availability() }], ctx);
    const m = results[0]!;
    expect(m.score).toBeGreaterThan(0);
    expect(m.recommendedOffer.cents).toBeGreaterThanOrEqual(load().targetRate.cents);
    expect(m.recommendedOffer.cents).toBeLessThanOrEqual(load().maxRate.cents);
    expect(m.estimatedPickupArrival).not.toBeNull();
    expect(m.confidence).toBeGreaterThan(0);
    expect(m.explanationInputs).toHaveProperty('carrierName', 'Acme Trucking');
  });

  it('recommends a lower offer for a stronger match (deterministic)', () => {
    const strong = rankMatches(load(), [{ carrier: carrier({ preferred: true, onTimeDeliveryRate: 1, acceptanceRate: 1 }), availability: availability() }], ctx)[0]!;
    const weak = rankMatches(load(), [{ carrier: carrier({ preferred: false, onTimeDeliveryRate: 0.8, acceptanceRate: 0.3 }), availability: availability() }], ctx)[0]!;
    expect(strong.score).toBeGreaterThan(weak.score);
    expect(strong.recommendedOffer.cents).toBeLessThanOrEqual(weak.recommendedOffer.cents);
  });
});
