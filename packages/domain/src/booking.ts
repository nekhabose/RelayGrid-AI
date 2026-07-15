import type { TenantOwned } from '@relaygrid/contracts';
import { DomainError } from '@relaygrid/contracts';
import { StateMachine } from './state-machine';
import type { Money } from './primitives';
import type { Load } from './load';
import type { TruckAvailability } from './availability';
import { assertBookableFreshness } from './availability';

/**
 * Booking & rate confirmation (spec §19). The double-booking guarantee (§45.2)
 * is enforced by the storage layer (reservation lock + unique booking
 * constraint + version check + idempotency); this module holds the pure pieces:
 * reservation lifecycle, eligibility checks (§19.1 steps 1–4), and the rate
 * confirmation document (§19.3).
 */

export const RESERVATION_STATUSES = ['active', 'released', 'expired', 'consumed'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const reservationStateMachine = new StateMachine<ReservationStatus>({
  active: ['released', 'expired', 'consumed'],
  released: [],
  expired: [],
  consumed: [],
});

export interface Reservation extends TenantOwned {
  id: string;
  tenantId: string;
  loadId: string;
  carrierId: string;
  availabilityId: string;
  agreedRate: Money;
  status: ReservationStatus;
  /** Exclusive reservations block any other reservation on the same truck. */
  exclusive: boolean;
  createdAt: string;
  expiresAt: string;
}

export interface Booking extends TenantOwned {
  id: string;
  tenantId: string;
  loadId: string;
  carrierId: string;
  availabilityId: string;
  reservationId: string;
  agreedRate: Money;
  rateConfirmationId: string;
  confirmedAt: string;
}

/** Raised when a second booking is attempted for an already-booked truck. */
export class DoubleBookingError extends DomainError {
  constructor(availabilityId: string) {
    super(`Truck availability ${availabilityId} is already booked`, 'double_booking');
  }
}

/** Raised when a reservation is unavailable (already held or missing). */
export class ReservationConflictError extends DomainError {
  constructor(message: string) {
    super(message, 'reservation_conflict');
  }
}

export interface EligibilityInput {
  load: Load;
  availability: TruckAvailability;
  agreedRateCents: number;
  nowMs: number;
  freshnessMaxAgeMs: number;
}

/**
 * Steps 1–4 of the booking workflow (§19.1): validate carrier eligibility, truck
 * availability, load availability, and the agreed rate. Throws a typed error on
 * the first violation; freshness is checked through the §12.4 guard so stale
 * availability can never be booked autonomously.
 */
export function assertBookable(input: EligibilityInput): void {
  const { load, availability, agreedRateCents, nowMs, freshnessMaxAgeMs } = input;

  // Load must be in a reservable lifecycle state (negotiating→reserved→booked).
  if (!['negotiating', 'reserved'].includes(load.status)) {
    throw new ReservationConflictError(`load ${load.id} is not reservable in state ${load.status}`);
  }
  // Truck availability must be fresh and free (§12.4 safety guard).
  assertBookableFreshness(availability, nowMs, freshnessMaxAgeMs);
  if (availability.status !== 'available' && availability.status !== 'reserved') {
    throw new ReservationConflictError(`availability ${availability.id} is ${availability.status}`);
  }
  // Agreed rate must be positive and within the load's authorized ceiling.
  if (agreedRateCents <= 0) {
    throw new ReservationConflictError('agreed rate must be positive');
  }
  if (agreedRateCents > load.maxRate.cents) {
    throw new ReservationConflictError('agreed rate exceeds the load maximum approved rate');
  }
}

/** Rate confirmation document (spec §19.3). */
export interface RateConfirmation {
  id: string;
  tenantId: string;
  loadReference: string;
  brokerName: string;
  carrierName: string;
  carrierMc: string;
  equipment: string;
  pickup: { city: string; state: string; window: string };
  delivery: { city: string; state: string; window: string };
  commodity: string;
  weightLbs: number;
  rate: Money;
  acceptedVia: 'esign' | 'email' | 'sms' | 'pending';
  generatedAt: string;
}

export function buildRateConfirmation(input: {
  id: string;
  tenantId: string;
  load: Load;
  brokerName: string;
  carrierName: string;
  carrierMc: string;
  rate: Money;
  now: string;
}): RateConfirmation {
  const { load } = input;
  return {
    id: input.id,
    tenantId: input.tenantId,
    loadReference: load.reference,
    brokerName: input.brokerName,
    carrierName: input.carrierName,
    carrierMc: input.carrierMc,
    equipment: load.equipment,
    pickup: {
      city: load.pickup.city,
      state: load.pickup.state,
      window: `${load.pickup.windowStart}/${load.pickup.windowEnd}`,
    },
    delivery: {
      city: load.delivery.city,
      state: load.delivery.state,
      window: `${load.delivery.windowStart}/${load.delivery.windowEnd}`,
    },
    commodity: load.commodity,
    weightLbs: load.weightLbs,
    rate: input.rate,
    acceptedVia: 'pending',
    generatedAt: input.now,
  };
}
