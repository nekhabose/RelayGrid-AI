import { describe, it, expect } from 'vitest';
import { ModelGateway, MockModelProvider, defaultPromptRegistry } from '@relaygrid/ai-gateway';
import { AVAILABILITY_CALL_PROMPT_ID } from '@relaygrid/domain';
import type { Application } from './application';
import type { CarrierResponder } from './cover-load-orchestrator';
import { AvailabilityCallAnalyst } from './availability-call-analyst';
import { AvailabilityCallDialogue, type LoadContext } from './availability-call-dialogue';
import { AvailabilityCallSession, TranscriptSpeaker } from './availability-call-session';
import { availabilityInput, carrierInput, ctx, loadInput, makeHarness } from './test-harness';

const LOAD_CTX: LoadContext = {
  brokerName: 'RelayGrid',
  equipmentLabel: 'dry van',
  originCity: 'Dallas',
  originState: 'TX',
  destinationCity: 'Phoenix',
  destinationState: 'AZ',
  pickupWhen: 'on 2026-07-20',
};

function scriptedAnalyst(json: string): AvailabilityCallAnalyst {
  const gateway = new ModelGateway({
    primary: new MockModelProvider({ [AVAILABILITY_CALL_PROMPT_ID]: json }),
    registry: defaultPromptRegistry(),
  });
  return new AvailabilityCallAnalyst(gateway, 'tenant-a');
}

/**
 * End-to-end proof of use case 1 with NO telephony: a fixture transcript walks
 * the exact production path — dialogue FSM → session transcript → gateway
 * extraction → API persistence → coverage signal — the "simulate first" harness
 * from §6 of the use-case doc.
 */
describe('availability call — end-to-end simulate (no telephony)', () => {
  it('drives dialogue → extraction → settle → viable coverage signal', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const { loadId } = await app.loadService.create(c, loadInput());
    const { carrierId } = await app.carrierService.create(
      c,
      carrierInput({ contacts: [{ name: 'Dana', phone: '+15125550000', role: 'dispatch' }] }),
    );

    // 1) Run the live-shaped conversation over a fixture transcript.
    const session = new AvailabilityCallSession(
      new AvailabilityCallDialogue(LOAD_CTX),
      scriptedAnalyst(
        JSON.stringify({
          outcome: 'interested',
          truckAvailable: true,
          equipmentType: 'dry_van',
          pickupAvailability: '2026-07-20T08:00:00-05:00',
          isCorrectDispatcher: true,
          followUpChannel: 'sms',
          followUpContact: null,
          confidence: 0.94,
        }),
      ),
      new TranscriptSpeaker(),
    );
    const { analysis } = await session.run([
      'yes this is dispatch',
      'sure, interested',
      'we have a van',
      'yes we can make it',
      'deliver by Wednesday',
      'text me',
    ]);
    expect(analysis.signal.viable).toBe(true);

    // 2) Settle the extraction through the API service (the webhook path).
    const initiated = await app.availabilityCallService.initiate(c, { loadId, carrierId });
    const settled = await app.availabilityCallService.settle(c, {
      correlationId: initiated.correlationId,
      extraction: analysis.extraction,
    });

    // 3) The persisted record and the coverage decision agree.
    expect(settled.outcome).toBe('interested');
    expect(settled.signal.viable).toBe(true);
    const stored = (await app.availabilityCallService.history(c, loadId))[0]!;
    expect(stored.status).toBe('completed');
    expect(stored.extraction?.pickupAvailability).toBe('2026-07-20T08:00:00-05:00');
  });
});

/** A responder that would book if ever reached — used to prove the screen gates it. */
function quotesFlat(cents: number): CarrierResponder {
  return { quote: () => cents };
}

async function openLoad(app: Application, c: ReturnType<typeof ctx>): Promise<string> {
  const load = await app.loadService.create(c, loadInput());
  await app.loadService.transition(c, load.loadId, 'validating');
  await app.loadService.transition(c, load.loadId, 'open');
  return load.loadId;
}

describe('cover-load step 0 — availability screen gates negotiation', () => {
  it('skips a carrier whose availability signal is non-viable, yielding no coverage', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const carrier = await app.carrierService.create(c, carrierInput());
    await app.availabilityService.post(c, availabilityInput(carrier.carrierId));
    const loadId = await openLoad(app, c);

    const result = await app.coverLoad.cover(c, loadId, {
      responder: quotesFlat(200_000),
      // Screen says: not a live candidate → never negotiate/book.
      availabilityScreen: () => ({
        viable: false,
        optedOut: false,
        wrongContact: false,
        equipmentType: null,
        pickupAvailability: null,
        reason: 'no_truck',
      }),
    });

    expect(result.status).toBe('no_coverage');
    expect(result.bookingId).toBeNull();
    expect(result.contacted).toBe(1); // the carrier WAS called (screened), just not negotiated
    expect(bus.ofType('booking.confirmed')).toHaveLength(0);
  });

  it('proceeds to book when the screen says the carrier is viable', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrier = await app.carrierService.create(c, carrierInput());
    await app.availabilityService.post(c, availabilityInput(carrier.carrierId));
    const loadId = await openLoad(app, c);

    const result = await app.coverLoad.cover(c, loadId, {
      responder: quotesFlat(200_000),
      availabilityScreen: () => ({
        viable: true,
        optedOut: false,
        wrongContact: false,
        equipmentType: 'dry_van',
        pickupAvailability: '2026-07-20T08:00:00-05:00',
        reason: 'interested',
      }),
    });

    expect(result.status).toBe('booked');
    expect(result.bookingId).not.toBeNull();
  });
});
