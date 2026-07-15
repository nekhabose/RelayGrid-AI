import type { TenantOwned } from '@relaygrid/contracts';
import { DomainError, ValidationError } from '@relaygrid/contracts';
import { StateMachine } from './state-machine';
import type { EquipmentType, GeoPoint } from './primitives';
import { isEquipmentType, normalizeState } from './primitives';

/**
 * Truck availability (spec §12). A carrier posting that a truck is free. The
 * §12.4 freshness rules are SAFETY-CRITICAL: stale availability must never drive
 * an autonomous booking, and newer posts supersede older ones.
 */

export const AVAILABILITY_STATUSES = [
  'available',
  'reserved',
  'booked',
  'expired',
  'withdrawn',
] as const;

export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

/** Legal availability transitions (spec §12.3). */
export const availabilityStateMachine = new StateMachine<AvailabilityStatus>({
  available: ['reserved', 'expired', 'withdrawn'],
  reserved: ['booked', 'available', 'expired', 'withdrawn'],
  booked: [],
  expired: [],
  withdrawn: [],
});

export interface TruckAvailability extends TenantOwned {
  id: string;
  tenantId: string;
  carrierId: string;
  equipment: EquipmentType;
  originCity: string;
  originState: string;
  origin: GeoPoint;
  /** Optional destination preference the carrier wants (soft signal). */
  destinationState: string | null;
  availableFrom: string;
  availableUntil: string;
  status: AvailabilityStatus;
  /** When the carrier last posted/refreshed this — the basis of freshness. */
  postedAt: string;
  /** Hard expiration (§12.4): past this the record is unusable. */
  expiresAt: string;
  version: number;
}

export interface NewAvailabilityInput {
  id: string;
  tenantId: string;
  carrierId: string;
  equipment: string;
  originCity: string;
  originState: string;
  origin: GeoPoint;
  destinationState?: string | null;
  availableFrom: string;
  availableUntil: string;
  postedAt: string;
  expiresAt: string;
}

export function createAvailability(input: NewAvailabilityInput): TruckAvailability {
  const issues: string[] = [];
  if (!isEquipmentType(input.equipment)) issues.push(`unknown equipment type: ${input.equipment}`);
  if (!input.carrierId) issues.push('carrierId is required');
  if (Date.parse(input.availableFrom) > Date.parse(input.availableUntil)) {
    issues.push('availableFrom must not be after availableUntil');
  }
  if (Date.parse(input.expiresAt) <= Date.parse(input.postedAt)) {
    issues.push('expiresAt must be after postedAt');
  }
  if (issues.length > 0) throw new ValidationError('Availability failed validation', issues);

  return {
    id: input.id,
    tenantId: input.tenantId,
    carrierId: input.carrierId,
    equipment: input.equipment as EquipmentType,
    originCity: input.originCity.trim(),
    originState: normalizeState(input.originState),
    origin: input.origin,
    destinationState: input.destinationState ? normalizeState(input.destinationState) : null,
    availableFrom: input.availableFrom,
    availableUntil: input.availableUntil,
    status: 'available',
    postedAt: input.postedAt,
    expiresAt: input.expiresAt,
    version: 1,
  };
}

/** Raised when a booking/matching action touches stale availability (§12.4). */
export class StaleAvailabilityError extends DomainError {
  constructor(availabilityId: string, reason: string) {
    super(`Availability ${availabilityId} is stale: ${reason}`, 'stale_availability');
  }
}

export interface FreshnessCheck {
  fresh: boolean;
  reason: string | null;
}

/**
 * Determine whether availability is fresh enough to act on (§12.4). It is stale
 * when past its hard expiration, or when its age exceeds the tenant-configured
 * maximum. `maxAgeMs` is the tenant's "reconfirm beyond this age" threshold.
 */
export function checkFreshness(
  a: TruckAvailability,
  nowMs: number,
  maxAgeMs: number,
): FreshnessCheck {
  if (a.status !== 'available' && a.status !== 'reserved') {
    return { fresh: false, reason: `status is ${a.status}` };
  }
  if (nowMs >= Date.parse(a.expiresAt)) {
    return { fresh: false, reason: 'past expiration' };
  }
  const ageMs = nowMs - Date.parse(a.postedAt);
  if (ageMs > maxAgeMs) {
    return { fresh: false, reason: 'exceeds max age; reconfirmation required' };
  }
  return { fresh: true, reason: null };
}

/**
 * Guard used before any autonomous booking (§12.4): throws unless the record is
 * fresh. This is the single choke point booking goes through so stale postings
 * can never be booked without an explicit reconfirmation upstream.
 */
export function assertBookableFreshness(
  a: TruckAvailability,
  nowMs: number,
  maxAgeMs: number,
): void {
  const { fresh, reason } = checkFreshness(a, nowMs, maxAgeMs);
  if (!fresh) throw new StaleAvailabilityError(a.id, reason ?? 'stale');
}

/**
 * Deduplicate availability, newest-supersedes-older (§12.4). Records are keyed by
 * (carrierId, equipment, originState); within a key only the record with the
 * latest `postedAt` survives. Stable and pure.
 */
export function dedupeNewestWins(records: TruckAvailability[]): TruckAvailability[] {
  const winners = new Map<string, TruckAvailability>();
  for (const rec of records) {
    const key = `${rec.carrierId}::${rec.equipment}::${rec.originState}`;
    const existing = winners.get(key);
    if (!existing || Date.parse(rec.postedAt) > Date.parse(existing.postedAt)) {
      winners.set(key, rec);
    }
  }
  return [...winners.values()];
}
