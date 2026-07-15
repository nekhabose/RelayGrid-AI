import { describe, it, expect } from 'vitest';
import { DoubleBookingError, ReservationConflictError, StaleAvailabilityError } from '@relaygrid/domain';
import type { RequestContext } from '@relaygrid/contracts';
import type { Application } from './application';
import { availabilityInput, carrierInput, ctx, loadInput, makeHarness } from './test-harness';

/** Drive a freshly created load through its lifecycle to `negotiating`. */
async function driveToNegotiating(app: Application, c: RequestContext, loadId: string): Promise<void> {
  for (const to of ['validating', 'open', 'matching', 'sourcing', 'negotiating'] as const) {
    await app.loadService.transition(c, loadId, to);
  }
}

async function seed(app: Application, c: RequestContext): Promise<{ availabilityId: string; carrierId: string }> {
  const carrier = await app.carrierService.create(c, carrierInput());
  const av = await app.availabilityService.post(c, availabilityInput(carrier.carrierId));
  return { availabilityId: av.availabilityId, carrierId: carrier.carrierId };
}

describe('BookingService — double-booking prevention (§45.2, the MVP guarantee)', () => {
  it('two simultaneous booking attempts for the same truck → exactly one succeeds', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const { availabilityId, carrierId } = await seed(app, c);

    // Two different loads competing for the SAME truck.
    const loadA = await app.loadService.create(c, loadInput({ reference: 'A', idempotencyKey: 'la' }));
    const loadB = await app.loadService.create(c, loadInput({ reference: 'B', idempotencyKey: 'lb' }));
    await driveToNegotiating(app, c, loadA.loadId);
    await driveToNegotiating(app, c, loadB.loadId);

    const attempt = (loadId: string, key: string) =>
      app.bookingService.book(c, {
        loadId,
        availabilityId,
        carrierId,
        carrierName: 'Acme',
        carrierMc: '123456',
        brokerName: 'RelayGrid',
        agreedRateCents: 200_000,
        idempotencyKey: key,
      });

    const results = await Promise.allSettled([
      attempt(loadA.loadId, 'book-a'),
      attempt(loadB.loadId, 'book-b'),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    // The loser fails with a typed conflict, not a generic error.
    const reason = (rejected[0] as PromiseRejectedResult).reason;
    expect(
      reason instanceof ReservationConflictError || reason instanceof DoubleBookingError,
    ).toBe(true);

    // Exactly one booking exists platform-wide.
    const store = app.ports.bookings as { bookingCountAllTenants(): number };
    expect(store.bookingCountAllTenants()).toBe(1);
    // Exactly one booking.confirmed event was emitted.
    expect((app.ports.events as { ofType(t: string): unknown[] }).ofType('booking.confirmed')).toHaveLength(1);
  });

  it('is idempotent: replaying the same booking key does not double-book', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const { availabilityId, carrierId } = await seed(app, c);
    const load = await app.loadService.create(c, loadInput());
    await driveToNegotiating(app, c, load.loadId);

    const book = () =>
      app.bookingService.book(c, {
        loadId: load.loadId,
        availabilityId,
        carrierId,
        carrierName: 'Acme',
        carrierMc: '123456',
        brokerName: 'RelayGrid',
        agreedRateCents: 200_000,
        idempotencyKey: 'same-key',
      });

    const first = await book();
    const second = await book();
    expect(second.replayed).toBe(true);
    expect(second.bookingId).toBe(first.bookingId);
    const store = app.ports.bookings as { bookingCountAllTenants(): number };
    expect(store.bookingCountAllTenants()).toBe(1);
  });

  it('refuses to book stale availability (§12.4 safety guard)', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrier = await app.carrierService.create(c, carrierInput());
    // Posted 6h before CLOCK_NOW → exceeds the 4h default max age.
    const av = await app.availabilityService.post(
      c,
      availabilityInput(carrier.carrierId, { postedAt: '2026-07-14T03:00:00.000Z', idempotencyKey: 'stale' }),
    );
    const load = await app.loadService.create(c, loadInput());
    await driveToNegotiating(app, c, load.loadId);

    await expect(
      app.bookingService.book(c, {
        loadId: load.loadId,
        availabilityId: av.availabilityId,
        carrierId: carrier.carrierId,
        carrierName: 'Acme',
        carrierMc: '123456',
        brokerName: 'RelayGrid',
        agreedRateCents: 200_000,
        idempotencyKey: 'book-stale',
      }),
    ).rejects.toBeInstanceOf(StaleAvailabilityError);
    const store = app.ports.bookings as { bookingCountAllTenants(): number };
    expect(store.bookingCountAllTenants()).toBe(0);
  });

  it('rejects a booking whose rate exceeds the load authority', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const { availabilityId, carrierId } = await seed(app, c);
    const load = await app.loadService.create(c, loadInput());
    await driveToNegotiating(app, c, load.loadId);

    await expect(
      app.bookingService.book(c, {
        loadId: load.loadId,
        availabilityId,
        carrierId,
        carrierName: 'Acme',
        carrierMc: '123456',
        brokerName: 'RelayGrid',
        agreedRateCents: 300_000, // > maxRate 240_000
        idempotencyKey: 'over-authority',
      }),
    ).rejects.toBeInstanceOf(ReservationConflictError);
  });
});
