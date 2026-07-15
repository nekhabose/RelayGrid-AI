import { describe, expect, it } from 'vitest';
import type { RequestContext, Role } from '@relaygrid/contracts';
import { usd } from '@relaygrid/domain';
import { InMemoryEventBus } from '@relaygrid/events';
import { buildApplication, type Application } from '@relaygrid/app-core';
import { createActivities } from './activities';

/**
 * Unit coverage for the Workstream G1.1 activities. A real Temporal cluster is
 * not needed to prove the two things that matter: (1) activities delegate to the
 * real app-core services rather than returning stub constants, and (2) the
 * cover-load activity honours the book-exactly-once invariant when it is retried
 * — which is exactly what a worker crash-and-resume triggers (exit gate G1 #1).
 * The full durable execution runs against a Temporal cluster in staging.
 */
const TENANT = 'tenant-a';

function ctx(): RequestContext {
  return {
    tenantId: TENANT,
    userId: 'tester',
    roles: ['platform_administrator'] as Role[],
    correlationId: 'corr-1',
    actorType: 'user',
  };
}

function build(): { app: Application; bus: InMemoryEventBus } {
  const bus = new InMemoryEventBus();
  const app = buildApplication({ events: bus });
  return { app, bus };
}

async function seedCoverableLoad(app: Application, c: RequestContext) {
  const carrier = await app.carrierService.create(c, {
    legalName: 'Acme Trucking',
    mcNumber: '123456',
    dotNumber: '7777',
    equipmentTypes: ['dry_van'],
    operatingStates: ['IL', 'TX'],
    preferred: true,
    idempotencyKey: 'carrier-key-1',
  });
  const avail = await app.availabilityService.post(c, {
    carrierId: carrier.carrierId,
    equipment: 'dry_van',
    originCity: 'Chicago',
    originState: 'IL',
    origin: { lat: 41.9, lng: -87.7 },
    availableFrom: new Date(Date.now() - 3600_000).toISOString(),
    availableUntil: new Date(Date.now() + 5 * 24 * 3600_000).toISOString(),
    postedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 6 * 3600_000).toISOString(),
    idempotencyKey: 'av-key-1',
  });
  const load = await app.loadService.create(c, {
    reference: 'REF-1',
    source: 'manual',
    equipment: 'dry_van',
    commodity: 'palletized freight',
    weightLbs: 40_000,
    pickup: {
      kind: 'pickup',
      city: 'Chicago',
      state: 'IL',
      location: { lat: 41.85, lng: -87.65 },
      windowStart: new Date(Date.now() + 24 * 3600_000).toISOString(),
      windowEnd: new Date(Date.now() + 36 * 3600_000).toISOString(),
    },
    delivery: {
      kind: 'delivery',
      city: 'Dallas',
      state: 'TX',
      location: { lat: 32.78, lng: -96.8 },
      windowStart: new Date(Date.now() + 72 * 3600_000).toISOString(),
      windowEnd: new Date(Date.now() + 80 * 3600_000).toISOString(),
    },
    targetRate: usd(1800),
    maxRate: usd(2400),
    idempotencyKey: 'load-key-1',
  });
  await app.loadService.transition(c, load.loadId, 'validating');
  await app.loadService.transition(c, load.loadId, 'open');
  return { loadId: load.loadId, availabilityId: avail.availabilityId };
}

describe('workflow activities (G1.1)', () => {
  it('validateLoad delegates to LoadService', async () => {
    const { app } = build();
    const c = ctx();
    const { loadId } = await seedCoverableLoad(app, c);
    const acts = createActivities(app);

    expect(await acts.validateLoad({ tenantId: TENANT, loadId, correlationId: 'w' })).toEqual({
      ok: true,
    });
    expect(
      await acts.validateLoad({ tenantId: TENANT, loadId: 'does-not-exist', correlationId: 'w' }),
    ).toEqual({ ok: false });
  });

  it('runCoverLoad books exactly one carrier via the real orchestrator', async () => {
    const { app, bus } = build();
    const c = ctx();
    const { loadId } = await seedCoverableLoad(app, c);
    const acts = createActivities(app);

    const result = await acts.runCoverLoad({ tenantId: TENANT, loadId, correlationId: 'w' });

    expect(result.status).toBe('booked');
    expect(result.bookingId).not.toBeNull();
    expect(bus.ofType('booking.confirmed')).toHaveLength(1);
    expect((await app.bookingService.bookingForLoad(c, loadId))?.availabilityId).toBeTruthy();
  });

  it('is crash-safe: a retried reserve-and-book books exactly once (exit gate #1)', async () => {
    const { app } = build();
    const c = ctx();
    const { loadId, availabilityId } = await seedCoverableLoad(app, c);
    const acts = createActivities(app);

    await acts.runCoverLoad({ tenantId: TENANT, loadId, correlationId: 'w' });
    const first = await app.bookingService.bookingForLoad(c, loadId);
    expect(first).not.toBeNull();

    // Model a worker crash after the reservation+booking committed but before the
    // run recorded completion: Temporal re-drives the reserve-and-book step. It
    // reuses the deterministic idempotency key, so it must replay — never book a
    // second time.
    const replay = await app.bookingService.book(c, {
      loadId,
      availabilityId,
      carrierId: first!.carrierId,
      carrierName: 'Acme',
      carrierMc: '123456',
      brokerName: 'RelayGrid Broker',
      agreedRateCents: first!.agreedRate.cents,
      idempotencyKey: `cover-${loadId}-${availabilityId}`,
    });
    expect(replay.replayed).toBe(true);
    expect(replay.bookingId).toBe(first!.id);
    expect(
      (app.ports.bookings as unknown as { bookingCountAllTenants(): number }).bookingCountAllTenants(),
    ).toBe(1);
  });

  it('runRecoverLoad delegates to RecoveryService for a booked load', async () => {
    const { app } = build();
    const c = ctx();
    const { loadId, availabilityId } = await seedCoverableLoad(app, c);
    const acts = createActivities(app);
    await acts.runCoverLoad({ tenantId: TENANT, loadId, correlationId: 'w' });

    const result = await acts.runRecoverLoad({
      tenantId: TENANT,
      loadId,
      availabilityId,
      correlationId: 'w',
    });
    expect(['rematching', 'escalated']).toContain(result.status);
    // The falloff moved the load back to a coverable status.
    const load = await app.loadService.get(c, loadId);
    expect(load?.status).toBe('sourcing');
  });
});
