import type { Pool } from 'pg';
import { TenantIsolationError, type RequestContext } from '@relaygrid/contracts';
import {
  DoubleBookingError,
  ReservationConflictError,
  type Booking,
  type Reservation,
} from '@relaygrid/domain';
import type { BookingStore } from '@relaygrid/app-core';
import { withTenantTransaction } from './client';

const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === UNIQUE_VIOLATION;
}

/**
 * Durable, Postgres-backed booking store — the production analogue of
 * InMemoryBookingStore that makes double-booking impossible at the database
 * layer (spec §45.2, §19). The guarantee rests on constraints in
 * migrations/0001_phase1_freight.sql, not on application timing:
 *
 *   - `reservations_active_truck_idx` — a partial UNIQUE index that permits at
 *     most one ACTIVE reservation per (tenant, truck);
 *   - `bookings_unique_truck_idx` — UNIQUE (tenant, availability): a truck is
 *     booked at most once;
 *   - `bookings_unique_load_idx` — UNIQUE (tenant, load): a load is covered once.
 *
 * A losing concurrent writer surfaces a unique-violation (SQLSTATE 23505), which
 * we translate to the same typed DoubleBookingError / ReservationConflictError the
 * in-memory store raises. Every statement runs through `withTenantTransaction`, so
 * RLS scopes reads/writes to the caller's tenant.
 */
export class PgBookingStore implements BookingStore {
  constructor(private readonly pool: Pool) {}

  private assertTenant(ctx: RequestContext, tenantId: string): void {
    if (tenantId !== ctx.tenantId) {
      throw new TenantIsolationError('Booking store access across tenants is forbidden');
    }
  }

  async reserveExclusive(ctx: RequestContext, reservation: Reservation): Promise<Reservation> {
    this.assertTenant(ctx, reservation.tenantId);
    return withTenantTransaction(this.pool, ctx, async (client) => {
      // A truck that is already booked can never be reserved again.
      const booked = await client.query(
        `SELECT 1 FROM bookings WHERE availability_id = $1`,
        [reservation.availabilityId],
      );
      if (booked.rowCount && booked.rowCount > 0) {
        throw new DoubleBookingError(reservation.availabilityId);
      }
      try {
        await client.query(
          `INSERT INTO reservations
             (id, tenant_id, load_id, carrier_id, availability_id, agreed_rate_cents, status, exclusive, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            reservation.id,
            reservation.tenantId,
            reservation.loadId,
            reservation.carrierId,
            reservation.availabilityId,
            reservation.agreedRate.cents,
            reservation.status,
            reservation.exclusive,
            reservation.createdAt,
            reservation.expiresAt,
          ],
        );
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new ReservationConflictError(
            `availability ${reservation.availabilityId} already reserved`,
          );
        }
        throw err;
      }
      return reservation;
    });
  }

  async confirmBooking(ctx: RequestContext, booking: Booking): Promise<Booking> {
    this.assertTenant(ctx, booking.tenantId);
    return withTenantTransaction(this.pool, ctx, async (client) => {
      const existing = await client.query(
        `SELECT 1 FROM bookings WHERE availability_id = $1`,
        [booking.availabilityId],
      );
      if (existing.rowCount && existing.rowCount > 0) {
        throw new DoubleBookingError(booking.availabilityId);
      }
      const reservationRows = await client.query(
        `SELECT status FROM reservations WHERE id = $1 AND availability_id = $2`,
        [booking.reservationId, booking.availabilityId],
      );
      const res = reservationRows.rows[0];
      if (!res || res.status !== 'active') {
        throw new ReservationConflictError(
          `no active reservation ${booking.reservationId} for availability ${booking.availabilityId}`,
        );
      }
      try {
        await client.query(
          `INSERT INTO bookings
             (id, tenant_id, load_id, carrier_id, availability_id, reservation_id, agreed_rate_cents, rate_confirmation_id, confirmed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            booking.id,
            booking.tenantId,
            booking.loadId,
            booking.carrierId,
            booking.availabilityId,
            booking.reservationId,
            booking.agreedRate.cents,
            booking.rateConfirmationId,
            booking.confirmedAt,
          ],
        );
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new DoubleBookingError(booking.availabilityId);
        }
        throw err;
      }
      await client.query(`UPDATE reservations SET status = 'consumed' WHERE id = $1`, [
        booking.reservationId,
      ]);
      return booking;
    });
  }

  async releaseReservation(ctx: RequestContext, availabilityId: string): Promise<void> {
    await withTenantTransaction(this.pool, ctx, async (client) => {
      await client.query(
        `UPDATE reservations SET status = 'released'
          WHERE availability_id = $1 AND status = 'active'`,
        [availabilityId],
      );
    });
  }

  async activeReservation(ctx: RequestContext, availabilityId: string): Promise<Reservation | null> {
    return withTenantTransaction(this.pool, ctx, async (client) => {
      const { rows } = await client.query(
        `SELECT * FROM reservations WHERE availability_id = $1 AND status = 'active'`,
        [availabilityId],
      );
      return rows[0] ? this.toReservation(rows[0]) : null;
    });
  }

  async bookingForAvailability(ctx: RequestContext, availabilityId: string): Promise<Booking | null> {
    return withTenantTransaction(this.pool, ctx, async (client) => {
      const { rows } = await client.query(
        `SELECT * FROM bookings WHERE availability_id = $1`,
        [availabilityId],
      );
      return rows[0] ? this.toBooking(rows[0]) : null;
    });
  }

  async bookingForLoad(ctx: RequestContext, loadId: string): Promise<Booking | null> {
    return withTenantTransaction(this.pool, ctx, async (client) => {
      const { rows } = await client.query(`SELECT * FROM bookings WHERE load_id = $1`, [loadId]);
      return rows[0] ? this.toBooking(rows[0]) : null;
    });
  }

  private toReservation(row: Record<string, unknown>): Reservation {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      loadId: row.load_id as string,
      carrierId: row.carrier_id as string,
      availabilityId: row.availability_id as string,
      agreedRate: { cents: Number(row.agreed_rate_cents), currency: 'USD' },
      status: row.status as Reservation['status'],
      exclusive: row.exclusive as boolean,
      createdAt: new Date(row.created_at as string).toISOString(),
      expiresAt: new Date(row.expires_at as string).toISOString(),
    };
  }

  private toBooking(row: Record<string, unknown>): Booking {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      loadId: row.load_id as string,
      carrierId: row.carrier_id as string,
      availabilityId: row.availability_id as string,
      reservationId: row.reservation_id as string,
      agreedRate: { cents: Number(row.agreed_rate_cents), currency: 'USD' },
      rateConfirmationId: row.rate_confirmation_id as string,
      confirmedAt: new Date(row.confirmed_at as string).toISOString(),
    };
  }
}
