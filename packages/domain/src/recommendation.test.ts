import { describe, it, expect } from 'vitest';
import { InvalidTransitionError, ValidationError } from '@relaygrid/contracts';
import { createLoad, type Load } from './load';
import { createCarrier, type Carrier } from './carrier';
import { createAvailability, type TruckAvailability } from './availability';
import type { MatchContext } from './matching';
import { usd } from './primitives';
import {
  applyOfferCounter,
  applyOfferStatus,
  createCarrierOffer,
  rankLoadsForCarrier,
} from './recommendation';

const NOW = Date.parse('2026-07-14T09:00:00.000Z');

function load(overrides: Partial<Parameters<typeof createLoad>[0]> = {}): Load {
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
    ...overrides,
  });
}

const carrier: Carrier = createCarrier({
  id: 'carrier-1',
  tenantId: 'tenant-a',
  legalName: 'Acme Trucking',
  mcNumber: '123456',
  equipmentTypes: ['dry_van'],
  operatingStates: ['IL', 'TX'],
  createdBy: 'u',
  now: '2026-07-14T00:00:00.000Z',
});

const availability: TruckAvailability = createAvailability({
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
});

const ctx: MatchContext = { nowMs: NOW, freshnessMaxAgeMs: 4 * 3600_000, maxRiskScore: 0.6 };

describe('rankLoadsForCarrier (§13 carrier-facing)', () => {
  it('ranks an eligible load ahead of an ineligible one', () => {
    const good = load({ id: 'load-good' });
    const wrongEquip = load({ id: 'load-bad', reference: 'REF-2', equipment: 'reefer' });
    const ranked = rankLoadsForCarrier([wrongEquip, good], carrier, availability, ctx);
    expect(ranked[0]!.loadId).toBe('load-good');
    expect(ranked[0]!.eligible).toBe(true);
    expect(ranked[0]!.recommendedOfferCents).toBeGreaterThanOrEqual(180000);
    expect(ranked[0]!.recommendedOfferCents).toBeLessThanOrEqual(240000);
    const bad = ranked.find((r) => r.loadId === 'load-bad')!;
    expect(bad.eligible).toBe(false);
    expect(bad.rejectionReasons.join(' ')).toMatch(/equipment/);
  });
});

describe('carrier offer lifecycle (§18.1)', () => {
  function offer() {
    return createCarrierOffer({
      id: 'offer-1',
      tenantId: 'tenant-a',
      carrierId: 'carrier-1',
      loadId: 'load-1',
      availabilityId: 'av-1',
      channel: 'sms',
      offeredRateCents: 190000,
      now: '2026-07-14T09:00:00.000Z',
    });
  }

  it('validates the offered rate', () => {
    expect(() =>
      createCarrierOffer({
        id: 'o',
        tenantId: 'tenant-a',
        carrierId: 'carrier-1',
        loadId: 'load-1',
        availabilityId: 'av-1',
        channel: 'sms',
        offeredRateCents: 0,
        now: '2026-07-14T09:00:00.000Z',
      }),
    ).toThrow(ValidationError);
  });

  it('records a counter then an acceptance', () => {
    const countered = applyOfferCounter(offer(), 205000);
    expect(countered.status).toBe('countered');
    expect(countered.lastCarrierAskCents).toBe(205000);
    const accepted = applyOfferStatus(countered, 'accepted', 205000);
    expect(accepted.status).toBe('accepted');
    expect(accepted.offeredRateCents).toBe(205000);
  });

  it('rejects an illegal transition from a terminal state', () => {
    const declined = applyOfferStatus(offer(), 'declined');
    expect(() => applyOfferCounter(declined, 200000)).toThrow(InvalidTransitionError);
  });
});
