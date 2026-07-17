import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import type { CallHandle, PlaceCall, TelephonyProvider } from '@relaygrid/providers';
import { buildApplication } from './application';
import { carrierInput, ctx, loadInput, makeHarness } from './test-harness';

const goodExtraction = {
  outcome: 'interested',
  truckAvailable: true,
  equipmentType: 'dry_van',
  pickupAvailability: '2026-07-15T08:00:00.000Z',
  isCorrectDispatcher: true,
  followUpChannel: 'sms',
  followUpContact: '+14695551212',
  confidence: 0.92,
};

async function seed(app: ReturnType<typeof makeHarness>['app']) {
  const c = ctx();
  const { loadId } = await app.loadService.create(c, loadInput());
  const created = await app.carrierService.create(
    c,
    carrierInput({ contacts: [{ name: 'Dana', phone: '+15125550000', role: 'dispatch' }] }),
  );
  return { c, loadId, carrierId: created.carrierId };
}

describe('AvailabilityCallService — record-only (no telephony wired)', () => {
  it('initiates a persisted call, exposes context, and settles the outcome', async () => {
    const { app, bus } = makeHarness();
    const { c, loadId, carrierId } = await seed(app);

    const initiated = await app.availabilityCallService.initiate(c, { loadId, carrierId });
    expect(initiated.status).toBe('initiated');
    expect(initiated.dialed).toBe(false); // no telephony provider in the default harness
    expect(bus.ofType('carrier_call.initiated')).toHaveLength(1);

    const stored = await app.ports.carrierCalls.list(c);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.correlationId).toBe(initiated.correlationId);

    const context = await app.availabilityCallService.context(c, initiated.correlationId);
    expect(context.load.originCity).toBe('Chicago');
    expect(context.load.destinationCity).toBe('Dallas');
    expect(context.load.equipmentLabel).toBe('dry van');

    const settled = await app.availabilityCallService.settle(c, {
      correlationId: initiated.correlationId,
      extraction: goodExtraction,
    });
    expect(settled.outcome).toBe('interested');
    expect(settled.signal.viable).toBe(true);
    expect(bus.ofType('carrier_call.completed')).toHaveLength(1);

    const after = (await app.ports.carrierCalls.list(c))[0]!;
    expect(after.status).toBe('completed');
    expect(after.extraction?.followUpChannel).toBe('sms');
  });

  it('rejects an invalid extraction at the service boundary (untrusted input)', async () => {
    const { app } = makeHarness();
    const { c, loadId, carrierId } = await seed(app);
    const { correlationId } = await app.availabilityCallService.initiate(c, { loadId, carrierId });
    await expect(
      app.availabilityCallService.settle(c, { correlationId, extraction: { outcome: 'banana' } }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('AvailabilityCallService — dials when telephony is wired', () => {
  it('places the call and records the provider call id', async () => {
    const placed: PlaceCall[] = [];
    const telephony: TelephonyProvider = {
      name: 'fake-telephony',
      async health() {
        return { provider: 'fake-telephony', healthy: true };
      },
      async placeCall(input: PlaceCall): Promise<CallHandle> {
        placed.push(input);
        return { callId: 'CA_fake_1', status: 'initiated' };
      },
    };
    const app = buildApplication({ telephony, messagingFrom: '+18005550000' });
    const { c, loadId, carrierId } = await seed(app);

    const initiated = await app.availabilityCallService.initiate(c, { loadId, carrierId });
    expect(initiated.dialed).toBe(true);
    expect(placed).toHaveLength(1);
    expect(placed[0]!.to).toBe('+15125550000'); // the dispatch contact
    expect(placed[0]!.from).toBe('+18005550000');
    expect(placed[0]!.correlationId).toBe(initiated.correlationId);

    const stored = (await app.ports.carrierCalls.list(c))[0]!;
    expect(stored.providerCallId).toBe('CA_fake_1');
    expect(stored.version).toBe(2); // bumped by attachProviderCall
  });
});
