import { describe, it, expect } from 'vitest';
import {
  assertBookableFreshness,
  availabilityStateMachine,
  checkFreshness,
  createAvailability,
  dedupeNewestWins,
  StaleAvailabilityError,
  type NewAvailabilityInput,
  type TruckAvailability,
} from './availability';

const HOUR = 60 * 60 * 1000;

function av(overrides: Partial<NewAvailabilityInput> = {}): TruckAvailability {
  return createAvailability({
    id: 'av-1',
    tenantId: 'tenant-a',
    carrierId: 'carrier-1',
    equipment: 'dry_van',
    originCity: 'Chicago',
    originState: 'il',
    origin: { lat: 41.85, lng: -87.65 },
    availableFrom: '2026-07-14T00:00:00.000Z',
    availableUntil: '2026-07-20T00:00:00.000Z',
    postedAt: '2026-07-14T00:00:00.000Z',
    expiresAt: '2026-07-14T12:00:00.000Z',
    ...overrides,
  });
}

describe('availability freshness (§12.4 — safety-critical)', () => {
  const posted = Date.parse('2026-07-14T00:00:00.000Z');

  it('is fresh within the max-age window and before expiry', () => {
    const check = checkFreshness(av(), posted + 1 * HOUR, 4 * HOUR);
    expect(check.fresh).toBe(true);
  });

  it('is stale once it exceeds the tenant max age (reconfirmation required)', () => {
    const check = checkFreshness(av(), posted + 5 * HOUR, 4 * HOUR);
    expect(check.fresh).toBe(false);
    expect(check.reason).toMatch(/reconfirmation/);
  });

  it('is stale past the hard expiration even within max age', () => {
    const check = checkFreshness(av(), posted + 13 * HOUR, 24 * HOUR);
    expect(check.fresh).toBe(false);
    expect(check.reason).toBe('past expiration');
  });

  it('assertBookableFreshness throws on stale availability', () => {
    expect(() => assertBookableFreshness(av(), posted + 5 * HOUR, 4 * HOUR)).toThrow(
      StaleAvailabilityError,
    );
    expect(() => assertBookableFreshness(av(), posted + 1 * HOUR, 4 * HOUR)).not.toThrow();
  });

  it('treats non-available/reserved statuses as unusable', () => {
    const booked = { ...av(), status: 'booked' as const };
    expect(checkFreshness(booked, posted + HOUR, 4 * HOUR).fresh).toBe(false);
  });
});

describe('availability dedupe (§12.4 newest-supersedes)', () => {
  it('keeps only the newest post per (carrier, equipment, origin state)', () => {
    const older = av({ id: 'old', postedAt: '2026-07-14T00:00:00.000Z' });
    const newer = av({ id: 'new', postedAt: '2026-07-14T06:00:00.000Z' });
    const other = av({ id: 'other', carrierId: 'carrier-2' });
    const result = dedupeNewestWins([older, newer, other]);
    const ids = result.map((r) => r.id).sort();
    expect(ids).toEqual(['new', 'other']);
  });
});

describe('availability state machine (§12.3)', () => {
  it('allows available→reserved→booked but not booked→anything', () => {
    expect(availabilityStateMachine.canTransition('available', 'reserved')).toBe(true);
    expect(availabilityStateMachine.canTransition('reserved', 'booked')).toBe(true);
    expect(availabilityStateMachine.nextStates('booked')).toHaveLength(0);
  });

  it('allows releasing a reservation back to available', () => {
    expect(availabilityStateMachine.canTransition('reserved', 'available')).toBe(true);
  });
});
