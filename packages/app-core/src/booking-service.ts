import {
  NotFoundError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  assertBookable,
  buildRateConfirmation,
  loadStateMachine,
  type Booking,
  type Load,
  type RateConfirmation,
  type Reservation,
  type TruckAvailability,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import type { BookingStore } from './booking-store';
import { audit, type ServiceDeps } from './service-context';

export interface BookingServiceDeps extends ServiceDeps {
  loads: MutableRepository<Load>;
  availability: MutableRepository<TruckAvailability>;
  bookings: BookingStore;
}

export interface BookInput {
  loadId: string;
  availabilityId: string;
  carrierId: string;
  carrierName: string;
  carrierMc: string;
  brokerName: string;
  agreedRateCents: number;
  idempotencyKey: string;
  freshnessMaxAgeMs?: number;
  reservationTtlMs?: number;
  exclusive?: boolean;
}

export interface BookResult {
  bookingId: string;
  reservationId: string;
  rateConfirmationId: string;
  replayed: boolean;
}

/**
 * Booking & rate confirmation (spec §19 / plan Epic 1.10). This is where the
 * MVP's most important guarantee lives: **exactly one carrier is booked per
 * truck, never two** (§45.2). Four independent mechanisms combine —
 *   1. idempotency key (a retried request never double-executes),
 *   2. an exclusive reservation lock (claims the truck atomically),
 *   3. a unique booking constraint on the availability (a second confirm fails),
 *   4. an optimistic version check when flipping availability/load to booked.
 * Two concurrent attempts for the same truck therefore resolve to one booking
 * and one typed conflict error.
 */
export class BookingService {
  constructor(private readonly deps: BookingServiceDeps) {}

  async book(ctx: RequestContext, input: BookInput): Promise<BookResult> {
    return withSpan('BookingService.book', async () => {
      try {
        authorize(ctx, 'loads:book', ctx.tenantId);
      } catch (err) {
        await audit(this.deps, ctx, {
          action: 'booking.confirm',
          resourceType: 'booking',
          resourceId: null,
          outcome: 'denied',
          reason: err instanceof Error ? err.message : 'denied',
        });
        throw err;
      }

      const { value, replayed } = await this.deps.idempotency.remember(
        ctx.tenantId,
        input.idempotencyKey,
        () => this.runBooking(ctx, input),
      );
      return { ...value, replayed };
    });
  }

  private async runBooking(ctx: RequestContext, input: BookInput): Promise<Omit<BookResult, 'replayed'>> {
    const nowMs = this.deps.clock.now().getTime();
    const nowIso = this.deps.clock.now().toISOString();
    const freshnessMaxAgeMs = input.freshnessMaxAgeMs ?? 4 * 60 * 60 * 1000;

    const load = await this.deps.loads.findById(ctx, input.loadId);
    if (!load) throw new NotFoundError(`load ${input.loadId} not found`);
    const availability = await this.deps.availability.findById(ctx, input.availabilityId);
    if (!availability) throw new NotFoundError(`availability ${input.availabilityId} not found`);

    // Track our own reservation so a failure never releases a rival's lock.
    let ownReservationId: string | null = null;
    try {
      // Steps 1–4 (§19.1): eligibility, freshness (§12.4), rate within authority.
      assertBookable({
        load,
        availability,
        agreedRateCents: input.agreedRateCents,
        nowMs,
        freshnessMaxAgeMs,
      });

      // Step 5: temporary EXCLUSIVE reservation — atomic truck lock.
      const reservation: Reservation = {
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        loadId: input.loadId,
        carrierId: input.carrierId,
        availabilityId: input.availabilityId,
        agreedRate: { cents: input.agreedRateCents, currency: 'USD' },
        status: 'active',
        exclusive: input.exclusive ?? true,
        createdAt: nowIso,
        expiresAt: new Date(nowMs + (input.reservationTtlMs ?? 15 * 60 * 1000)).toISOString(),
      };
      await this.deps.bookings.reserveExclusive(ctx, reservation);
      ownReservationId = reservation.id;
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'reservation.created',
          aggregateId: reservation.id,
          aggregateType: 'reservation',
          payload: { loadId: input.loadId, availabilityId: input.availabilityId },
        }),
      );

      // Step 8: rate confirmation document (§19.3).
      const rateConfirmation: RateConfirmation = buildRateConfirmation({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        load,
        brokerName: input.brokerName,
        carrierName: input.carrierName,
        carrierMc: input.carrierMc,
        rate: { cents: input.agreedRateCents, currency: 'USD' },
        now: nowIso,
      });

      // Step 10: transactional confirm — the unique booking constraint.
      const booking: Booking = {
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        loadId: input.loadId,
        carrierId: input.carrierId,
        availabilityId: input.availabilityId,
        reservationId: reservation.id,
        agreedRate: { cents: input.agreedRateCents, currency: 'USD' },
        rateConfirmationId: rateConfirmation.id,
        confirmedAt: nowIso,
      };
      await this.deps.bookings.confirmBooking(ctx, booking);

      // Flip availability and load to booked with optimistic version checks.
      await this.deps.availability.update(
        ctx,
        { ...availability, status: 'booked', version: availability.version + 1 },
        availability.version,
      );
      await this.reserveThenBookLoad(ctx, load);

      // Step 13/14: notify + start tracking; stop outreach (durable workflow).
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'booking.confirmed',
          aggregateId: booking.id,
          aggregateType: 'booking',
          payload: {
            loadId: input.loadId,
            carrierId: input.carrierId,
            rateCents: input.agreedRateCents,
          },
        }),
      );
      await this.deps.workflows.start(
        'trackShipmentWorkflow',
        { bookingId: booking.id, loadId: input.loadId },
        {
          workflowId: `track-${booking.id}`,
          tenantId: ctx.tenantId,
          correlationId: ctx.correlationId,
        },
      );
      await audit(this.deps, ctx, {
        action: 'booking.confirm',
        resourceType: 'booking',
        resourceId: booking.id,
        outcome: 'success',
        metadata: { loadId: input.loadId, availabilityId: input.availabilityId, rateCents: input.agreedRateCents },
      });

      return {
        bookingId: booking.id,
        reservationId: reservation.id,
        rateConfirmationId: rateConfirmation.id,
      };
    } catch (err) {
      // Release ONLY a lock we took (not a rival's) so the truck can be
      // re-attempted (§19.2). If we never reserved, there is nothing to release.
      if (ownReservationId) {
        const active = await this.deps.bookings.activeReservation(ctx, input.availabilityId);
        if (active?.id === ownReservationId) {
          await this.deps.bookings.releaseReservation(ctx, input.availabilityId);
        }
      }
      await audit(this.deps, ctx, {
        action: 'booking.confirm',
        resourceType: 'booking',
        resourceId: null,
        outcome: 'failure',
        reason: err instanceof Error ? err.message : 'booking failed',
        metadata: { loadId: input.loadId, availabilityId: input.availabilityId },
      });
      throw err;
    }
  }

  /** Walk the load lifecycle negotiating→reserved→booked (§11.4). */
  private async reserveThenBookLoad(ctx: RequestContext, load: Load): Promise<void> {
    let current = load;
    if (current.status === 'negotiating') {
      const reserved: Load = {
        ...current,
        status: loadStateMachine.assertTransition(current.status, 'reserved'),
        version: current.version + 1,
        updatedAt: this.deps.clock.now().toISOString(),
      };
      await this.deps.loads.update(ctx, reserved, current.version);
      current = reserved;
    }
    const booked: Load = {
      ...current,
      status: loadStateMachine.assertTransition(current.status, 'booked'),
      version: current.version + 1,
      updatedAt: this.deps.clock.now().toISOString(),
    };
    await this.deps.loads.update(ctx, booked, current.version);
  }

  async bookingForLoad(ctx: RequestContext, loadId: string): Promise<Booking | null> {
    authorize(ctx, 'bookings:read', ctx.tenantId);
    return await this.deps.bookings.bookingForLoad(ctx, loadId);
  }
}
