import { describe, it, expect } from 'vitest';
import { createLoad, type Load } from './load';
import { createAvailability, type TruckAvailability } from './availability';
import { StaleAvailabilityError } from './availability';
import {
  assertBookable,
  buildRateConfirmation,
  ReservationConflictError,
  reservationStateMachine,
} from './booking';
import { usd } from './primitives';

const NOW = Date.parse('2026-07-14T09:00:00.000Z');

function load(status: Load['status'] = 'negotiating'): Load {
  const l = createLoad({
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
    maxRate: usd(2200),
    createdBy: 'u',
    now: '2026-07-14T00:00:00.000Z',
  });
  return { ...l, status };
}

function availability(): TruckAvailability {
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
  });
}

const maxAge = 4 * 3600_000;

describe('booking eligibility (§19.1 steps 1–4)', () => {
  it('passes for a reservable load, fresh truck, and in-authority rate', () => {
    expect(() =>
      assertBookable({ load: load(), availability: availability(), agreedRateCents: 200_000, nowMs: NOW, freshnessMaxAgeMs: maxAge }),
    ).not.toThrow();
  });

  it('rejects a rate above the load maximum approved rate', () => {
    expect(() =>
      assertBookable({ load: load(), availability: availability(), agreedRateCents: 230_000, nowMs: NOW, freshnessMaxAgeMs: maxAge }),
    ).toThrow(ReservationConflictError);
  });

  it('rejects booking on stale availability (§12.4 guard)', () => {
    const stale = { ...availability(), postedAt: '2026-07-14T00:00:00.000Z' }; // 9h old
    expect(() =>
      assertBookable({ load: load(), availability: stale, agreedRateCents: 200_000, nowMs: NOW, freshnessMaxAgeMs: maxAge }),
    ).toThrow(StaleAvailabilityError);
  });

  it('rejects a load that is not in a reservable state', () => {
    expect(() =>
      assertBookable({ load: load('draft'), availability: availability(), agreedRateCents: 200_000, nowMs: NOW, freshnessMaxAgeMs: maxAge }),
    ).toThrow(ReservationConflictError);
  });
});

describe('rate confirmation (§19.3) & reservation lifecycle (§19.2)', () => {
  it('builds a rate confirmation document with all required fields', () => {
    const rc = buildRateConfirmation({
      id: 'rc-1',
      tenantId: 'tenant-a',
      load: load(),
      brokerName: 'RelayGrid Broker',
      carrierName: 'Acme',
      carrierMc: '123456',
      rate: usd(2000),
      now: '2026-07-14T09:00:00.000Z',
    });
    expect(rc.loadReference).toBe('REF-1');
    expect(rc.rate.cents).toBe(200_000);
    expect(rc.acceptedVia).toBe('pending');
    expect(rc.pickup.state).toBe('IL');
    expect(rc.delivery.state).toBe('TX');
  });

  it('models the reservation state machine (active is terminal once consumed)', () => {
    expect(reservationStateMachine.canTransition('active', 'consumed')).toBe(true);
    expect(reservationStateMachine.canTransition('active', 'released')).toBe(true);
    expect(reservationStateMachine.nextStates('consumed')).toHaveLength(0);
  });
});
