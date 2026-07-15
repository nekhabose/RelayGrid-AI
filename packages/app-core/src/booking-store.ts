import { TenantIsolationError, type RequestContext } from '@relaygrid/contracts';
import {
  DoubleBookingError,
  ReservationConflictError,
  type Booking,
  type Reservation,
} from '@relaygrid/domain';

/**
 * The store that makes double-booking impossible (spec §45.2, §18.4). It is the
 * in-memory analogue of the production guarantee — a reservation lock plus a
 * UNIQUE constraint on (tenant_id, availability_id) in the bookings table:
 *
 *   - `reserveExclusive` claims a truck; a second active reservation is rejected.
 *   - `confirmBooking` writes the one-and-only booking for that truck.
 *
 * Both operations perform their check-and-set SYNCHRONOUSLY (no `await` between
 * read and write), so even two concurrent booking attempts for the same truck
 * cannot both succeed on Node's single-threaded event loop.
 */
export interface BookingStore {
  reserveExclusive(ctx: RequestContext, reservation: Reservation): Reservation;
  confirmBooking(ctx: RequestContext, booking: Booking): Booking;
  releaseReservation(ctx: RequestContext, availabilityId: string): void;
  activeReservation(ctx: RequestContext, availabilityId: string): Reservation | null;
  bookingForAvailability(ctx: RequestContext, availabilityId: string): Booking | null;
  bookingForLoad(ctx: RequestContext, loadId: string): Booking | null;
}

export class InMemoryBookingStore implements BookingStore {
  /** Active reservation per availabilityId (the exclusive truck lock). */
  private readonly activeByAvailability = new Map<string, Reservation>();
  /** The single confirmed booking per availabilityId (unique constraint). */
  private readonly bookingByAvailability = new Map<string, Booking>();
  private readonly bookings = new Map<string, Booking>();

  private assertTenant(ctx: RequestContext, tenantId: string): void {
    if (tenantId !== ctx.tenantId) {
      throw new TenantIsolationError('Booking store access across tenants is forbidden');
    }
  }

  reserveExclusive(ctx: RequestContext, reservation: Reservation): Reservation {
    this.assertTenant(ctx, reservation.tenantId);
    // --- critical section (synchronous) ---
    if (this.bookingByAvailability.has(reservation.availabilityId)) {
      throw new DoubleBookingError(reservation.availabilityId);
    }
    const existing = this.activeByAvailability.get(reservation.availabilityId);
    if (existing && existing.status === 'active') {
      throw new ReservationConflictError(
        `availability ${reservation.availabilityId} already reserved`,
      );
    }
    this.activeByAvailability.set(reservation.availabilityId, reservation);
    // --- end critical section ---
    return reservation;
  }

  confirmBooking(ctx: RequestContext, booking: Booking): Booking {
    this.assertTenant(ctx, booking.tenantId);
    // --- critical section (synchronous) ---
    if (this.bookingByAvailability.has(booking.availabilityId)) {
      throw new DoubleBookingError(booking.availabilityId);
    }
    const reservation = this.activeByAvailability.get(booking.availabilityId);
    if (!reservation || reservation.id !== booking.reservationId || reservation.status !== 'active') {
      throw new ReservationConflictError(
        `no active reservation ${booking.reservationId} for availability ${booking.availabilityId}`,
      );
    }
    reservation.status = 'consumed';
    this.bookingByAvailability.set(booking.availabilityId, booking);
    this.bookings.set(booking.id, booking);
    // --- end critical section ---
    return booking;
  }

  releaseReservation(ctx: RequestContext, availabilityId: string): void {
    const reservation = this.activeByAvailability.get(availabilityId);
    if (!reservation) return;
    this.assertTenant(ctx, reservation.tenantId);
    if (reservation.status === 'active') reservation.status = 'released';
    this.activeByAvailability.delete(availabilityId);
  }

  activeReservation(ctx: RequestContext, availabilityId: string): Reservation | null {
    const reservation = this.activeByAvailability.get(availabilityId);
    if (!reservation || reservation.tenantId !== ctx.tenantId) return null;
    return reservation.status === 'active' ? { ...reservation } : null;
  }

  bookingForAvailability(ctx: RequestContext, availabilityId: string): Booking | null {
    const booking = this.bookingByAvailability.get(availabilityId);
    if (!booking || booking.tenantId !== ctx.tenantId) return null;
    return { ...booking };
  }

  bookingForLoad(ctx: RequestContext, loadId: string): Booking | null {
    for (const booking of this.bookings.values()) {
      if (booking.loadId === loadId && booking.tenantId === ctx.tenantId) return { ...booking };
    }
    return null;
  }

  /** Test helper: total confirmed bookings across all tenants. */
  bookingCountAllTenants(): number {
    return this.bookings.size;
  }
}
