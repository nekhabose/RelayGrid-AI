import { describe, it, expect } from 'vitest';
import { CallExtractionSchema, type CallExtraction } from '@relaygrid/domain';
import { ExtractionResponder, type CallExtractionSource } from './voice-responder';
import { availabilityInput, carrierInput, ctx, loadInput, makeHarness } from './test-harness';

function extraction(partial: Partial<CallExtraction>): CallExtraction {
  return CallExtractionSchema.parse({
    outcome: 'counteroffer',
    rateCents: 200_000,
    availableDate: null,
    equipmentConfirmed: true,
    confidence: 0.9,
    notes: '',
    ...partial,
  });
}

/** A scripted source: first round counters high, then accepts within authority. */
function scriptedSource(scripts: CallExtraction[]): CallExtractionSource {
  return { extract: ({ round }) => scripts[Math.min(round, scripts.length - 1)]! };
}

describe('ExtractionResponder (plan Epic 1.7 seam)', () => {
  it('passes a validated quoted rate into negotiation', () => {
    const responder = new ExtractionResponder(scriptedSource([extraction({ rateCents: 210_000 })]));
    expect(responder.quote({ carrierId: 'c', availabilityId: 'a', loadId: 'l', brokerOfferCents: 180_000, round: 0 })).toBe(210_000);
  });

  it('returns null when the extraction carries no bookable rate (§26.7)', () => {
    const responder = new ExtractionResponder(scriptedSource([extraction({ outcome: 'no_answer', rateCents: null })]));
    expect(responder.quote({ carrierId: 'c', availabilityId: 'a', loadId: 'l', brokerOfferCents: 180_000, round: 0 })).toBeNull();
  });

  it('drives the cover-load flow end to end from schema-validated extractions', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrier = await app.carrierService.create(c, carrierInput());
    await app.availabilityService.post(c, availabilityInput(carrier.carrierId));
    const load = await app.loadService.create(c, loadInput({ reference: 'REF-V', idempotencyKey: 'v-1' }));
    await app.loadService.transition(c, load.loadId, 'validating');
    await app.loadService.transition(c, load.loadId, 'open');

    // Carrier quotes 2000.00 — within the 2400.00 authority → booked.
    const responder = new ExtractionResponder(scriptedSource([extraction({ outcome: 'counteroffer', rateCents: 200_000 })]));
    const result = await app.coverLoad.cover(c, load.loadId, { responder });

    expect(result.status).toBe('booked');
    const booking = await app.bookingService.bookingForLoad(c, load.loadId);
    expect(booking?.agreedRate.cents).toBe(200_000);
  });
});
