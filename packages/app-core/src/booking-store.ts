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
 * The in-memory implementation performs its check-and-set SYNCHRONOUSLY (no
 * `await` between read and write inside a method body), so even two concurrent
 * booking attempts for the same truck cannot both succeed on Node's
 * single-threaded event loop. The port is async so a durable Postgres adapter
 * (PgBookingStore) can back it with the equivalent UNIQUE-constraint guarantee
 * (spec §45.2) — see migrations/0001_phase1_freight.sql.
 */
export interface BookingStore {
  reserveExclusive(ctx: RequestContext, reservation: Reservation): Promise<Reservation>;
  confirmBooking(ctx: RequestContext, booking: Booking): Promise<Booking>;
  releaseReservation(ctx: RequestContext, availabilityId: string): Promise<void>;
  activeReservation(ctx: RequestContext, availabilityId: string): Promise<Reservation | null>;
  bookingForAvailability(ctx: RequestContext, availabilityId: string): Promise<Booking | null>;
  bookingForLoad(ctx: RequestContext, loadId: string): Promise<Booking | null>;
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

  async reserveExclusive(ctx: RequestContext, reservation: Reservation): Promise<Reservation> {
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

  async confirmBooking(ctx: RequestContext, booking: Booking): Promise<Booking> {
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

  async releaseReservation(ctx: RequestContext, availabilityId: string): Promise<void> {
    const reservation = this.activeByAvailability.get(availabilityId);
    if (!reservation) return;
    this.assertTenant(ctx, reservation.tenantId);
    if (reservation.status === 'active') reservation.status = 'released';
    this.activeByAvailability.delete(availabilityId);
  }

  async activeReservation(ctx: RequestContext, availabilityId: string): Promise<Reservation | null> {
    const reservation = this.activeByAvailability.get(availabilityId);
    if (!reservation || reservation.tenantId !== ctx.tenantId) return null;
    return reservation.status === 'active' ? { ...reservation } : null;
  }

  async bookingForAvailability(ctx: RequestContext, availabilityId: string): Promise<Booking | null> {
    const booking = this.bookingByAvailability.get(availabilityId);
    if (!booking || booking.tenantId !== ctx.tenantId) return null;
    return { ...booking };
  }

  async bookingForLoad(ctx: RequestContext, loadId: string): Promise<Booking | null> {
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
