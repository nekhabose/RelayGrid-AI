import { describe, it, expect } from 'vitest';
import type { RequestContext } from '@relaygrid/contracts';
import type { CarrierResponder } from './cover-load-orchestrator';
import type { Application } from './application';
import { availabilityInput, carrierInput, ctx, loadInput, makeHarness } from './test-harness';

/** A responder that always quotes a fixed rate (in cents), regardless of round. */
function quotesFlat(cents: number): CarrierResponder {
  return { quote: () => cents };
}

async function openLoad(app: Application, c: RequestContext, ref = 'REF-1', key = 'lk'): Promise<string> {
  const load = await app.loadService.create(c, loadInput({ reference: ref, idempotencyKey: key }));
  await app.loadService.transition(c, load.loadId, 'validating');
  await app.loadService.transition(c, load.loadId, 'open');
  return load.loadId;
}

describe('cover-load workflow (spec §43 MVP acceptance / plan Epic 1.11)', () => {
  it('creates→matches→negotiates→books exactly one carrier, fully audited', async () => {
    const { app, bus, audit } = makeHarness();
    const c = ctx();

    const carrier = await app.carrierService.create(c, carrierInput());
    await app.availabilityService.post(c, availabilityInput(carrier.carrierId));
    const loadId = await openLoad(app, c);

    const result = await app.coverLoad.cover(c, loadId, { responder: quotesFlat(200_000) });

    expect(result.status).toBe('booked');
    expect(result.bookingId).not.toBeNull();
    expect(result.contacted).toBeGreaterThanOrEqual(1);

    // The load and truck both reflect the booking.
    const load = await app.loadService.get(c, loadId);
    expect(load?.status).toBe('booked');
    const booking = await app.bookingService.bookingForLoad(c, loadId);
    expect(booking?.agreedRate.cents).toBe(200_000);

    // Side effects happened exactly once; the whole flow is on the audit trail.
    expect(bus.ofType('booking.confirmed')).toHaveLength(1);
    expect(bus.ofType('match.generated')).toHaveLength(1);
    expect(audit.all().some((a) => a.action === 'coverload.complete' && a.outcome === 'success')).toBe(true);
    // A durable tracking workflow was started (spec §19.1 step 14).
    expect((app.ports.workflows as { count(): number }).count()).toBe(1);
  });

  it('escalates to a human when the carrier ask exceeds authority (§24.1)', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrier = await app.carrierService.create(c, carrierInput());
    await app.availabilityService.post(c, availabilityInput(carrier.carrierId));
    const loadId = await openLoad(app, c);

    // maxRate is 2400.00 → an ask of 3000.00 is over authority.
    const result = await app.coverLoad.cover(c, loadId, { responder: quotesFlat(300_000) });

    expect(result.status).toBe('escalated');
    expect(result.bookingId).toBeNull();
    expect(result.escalations.length).toBeGreaterThan(0);

    // A pending review landed in the approval queue (§24.3), no booking made.
    const reviews = await app.ports.reviews.list(c);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.status).toBe('pending');
    expect(await app.bookingService.bookingForLoad(c, loadId)).toBeNull();
  });

  it('reports no_coverage when every carrier declines', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrier = await app.carrierService.create(c, carrierInput());
    await app.availabilityService.post(c, availabilityInput(carrier.carrierId));
    const loadId = await openLoad(app, c);

    const declines: CarrierResponder = { quote: () => null };
    const result = await app.coverLoad.cover(c, loadId, { responder: declines });
    expect(result.status).toBe('no_coverage');
    expect(result.bookingId).toBeNull();
  });

  it('isolates tenants: tenant B cannot cover or read tenant A’s load', async () => {
    const { app } = makeHarness();
    const a = ctx({ tenantId: 'tenant-a' });
    const b = ctx({ tenantId: 'tenant-b' });
    const carrier = await app.carrierService.create(a, carrierInput());
    await app.availabilityService.post(a, availabilityInput(carrier.carrierId));
    const loadId = await openLoad(app, a);

    expect(await app.loadService.get(b, loadId)).toBeNull();
    await expect(app.coverLoad.cover(b, loadId, { responder: quotesFlat(200_000) })).rejects.toThrow();
  });
});
