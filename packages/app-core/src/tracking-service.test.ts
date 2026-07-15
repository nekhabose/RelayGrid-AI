import { describe, it, expect } from 'vitest';
import { ConflictError, InvalidTransitionError, type RequestContext } from '@relaygrid/contracts';
import { availabilityInput, carrierInput, ctx, loadInput, makeHarness } from './test-harness';
import type { Application } from './application';

async function bookOne(app: Application, c: RequestContext): Promise<{ loadId: string }> {
  const carrier = await app.carrierService.create(c, carrierInput());
  const av = await app.availabilityService.post(c, availabilityInput(carrier.carrierId));
  const load = await app.loadService.create(c, loadInput());
  for (const to of ['validating', 'open', 'matching', 'sourcing', 'negotiating'] as const) {
    await app.loadService.transition(c, load.loadId, to);
  }
  await app.bookingService.book(c, {
    loadId: load.loadId,
    availabilityId: av.availabilityId,
    carrierId: carrier.carrierId,
    carrierName: 'Acme',
    carrierMc: '123456',
    brokerName: 'RelayGrid',
    agreedRateCents: 200_000,
    idempotencyKey: 'book-1',
  });
  return { loadId: load.loadId };
}

describe('TrackingService (§20)', () => {
  it('auto-starts a shipment when a booking is confirmed (§19.1 step 14)', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const { loadId } = await bookOne(app, c);
    const shipment = await app.trackingService.shipmentForLoad(c, loadId);
    expect(shipment).not.toBeNull();
    expect(shipment?.status).toBe('booked');
    expect(bus.ofType('shipment.created')).toHaveLength(1);
  });

  it('advances the lifecycle through legal transitions and refreshes position', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const { shipmentId } = await app.trackingService.startShipment(c, { loadId: 'l1', bookingId: 'bk1', carrierId: 'cr1' });

    await app.trackingService.recordEvent(c, { shipmentId, type: 'status_update', source: 'tms', assertedStatus: 'dispatched' });
    await app.trackingService.recordEvent(c, { shipmentId, type: 'status_update', source: 'driver_gps', assertedStatus: 'en_route_pickup' });
    const moved = await app.trackingService.recordEvent(c, {
      shipmentId,
      type: 'location_update',
      source: 'driver_gps',
      location: { lat: 39.1, lng: -94.6 },
      locationName: 'Kansas City, MO',
    });
    expect(moved.status).toBe('en_route_pickup');
    expect(moved.lastKnownLocation).toEqual({ lat: 39.1, lng: -94.6 });

    const events = await app.trackingService.listEvents(c, shipmentId);
    expect(events).toHaveLength(3);
  });

  it('rejects an illegal shipment transition', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const { shipmentId } = await app.trackingService.startShipment(c, { loadId: 'l1', bookingId: 'bk1', carrierId: 'cr1' });
    await expect(
      app.trackingService.recordEvent(c, { shipmentId, type: 'status_update', source: 'tms', assertedStatus: 'delivered' }),
    ).rejects.toBeInstanceOf(InvalidTransitionError);
  });

  it('detects exceptions, opens cases, and emits alerts (§20.4/§20.5)', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const { shipmentId } = await app.trackingService.startShipment(c, { loadId: 'l1', bookingId: 'bk1', carrierId: 'cr1' });
    const now = Date.parse('2026-07-15T12:00:00.000Z');
    const { findings, caseIds } = await app.trackingService.checkExceptions(c, shipmentId, {
      nowMs: now,
      scheduledPickupMs: now - 2 * 60 * 60 * 1000,
      arrivedPickup: false,
    });
    expect(findings.map((f) => f.type)).toContain('missed_pickup');
    expect(caseIds.length).toBeGreaterThan(0);
    expect(bus.ofType('shipment.exception_detected').length).toBe(caseIds.length);

    const open = await app.trackingService.listExceptions(c, { status: 'open' });
    expect(open.length).toBe(caseIds.length);
  });

  it('resolves an exception case; a re-resolve conflicts (409)', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const { shipmentId } = await app.trackingService.startShipment(c, { loadId: 'l1', bookingId: 'bk1', carrierId: 'cr1' });
    const now = Date.parse('2026-07-15T12:00:00.000Z');
    const { caseIds } = await app.trackingService.checkExceptions(c, shipmentId, {
      nowMs: now,
      lastContactMs: now - 3 * 60 * 60 * 1000,
    });
    const caseId = caseIds[0]!;
    const resolved = await app.trackingService.resolveException(c, caseId, { status: 'resolved', resolution: 'driver called' });
    expect(resolved.status).toBe('resolved');
    await expect(
      app.trackingService.resolveException(c, caseId, { status: 'escalated' }),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});
