import { describe, it, expect } from 'vitest';
import {
  AvailabilityCallExtractionSchema,
  reduceToCoverageSignal,
  type AvailabilityCallExtraction,
} from './availability-call';

function extraction(overrides: Partial<AvailabilityCallExtraction> = {}): AvailabilityCallExtraction {
  return AvailabilityCallExtractionSchema.parse({
    outcome: 'interested',
    truckAvailable: true,
    equipmentType: 'dry_van',
    pickupAvailability: '2026-07-20T08:00:00-05:00',
    isCorrectDispatcher: true,
    confidence: 0.9,
    ...overrides,
  });
}

describe('availability call extraction schema (§15.6 / §26.3)', () => {
  it('applies defaults for optional free-form/channel fields', () => {
    const e = extraction();
    expect(e.deliveryConstraints).toBe('');
    expect(e.followUpChannel).toBe('none');
    expect(e.notes).toBe('');
    expect(e.followUpContact).toBeNull();
  });

  it('accepts null for every unstated slot (null-unless-stated)', () => {
    const e = AvailabilityCallExtractionSchema.parse({
      outcome: 'no_answer',
      truckAvailable: null,
      equipmentType: null,
      pickupAvailability: null,
      isCorrectDispatcher: null,
      followUpContact: null,
      confidence: 0.1,
    });
    expect(e.truckAvailable).toBeNull();
    expect(e.pickupAvailability).toBeNull();
  });

  it('rejects an out-of-range confidence and an unknown outcome at the boundary', () => {
    expect(AvailabilityCallExtractionSchema.safeParse({ ...extraction(), confidence: 1.5 }).success).toBe(false);
    expect(AvailabilityCallExtractionSchema.safeParse({ ...extraction(), outcome: 'maybe' }).success).toBe(false);
  });
});

describe('reduceToCoverageSignal — §26.7 no-invented-facts guardrail', () => {
  it('is viable only when interested AND a truck was explicitly confirmed', () => {
    const sig = reduceToCoverageSignal(extraction({ outcome: 'interested', truckAvailable: true }));
    expect(sig.viable).toBe(true);
    expect(sig.equipmentType).toBe('dry_van');
    expect(sig.pickupAvailability).toBe('2026-07-20T08:00:00-05:00');
  });

  it('is NOT viable when interested but availability was never confirmed', () => {
    const sig = reduceToCoverageSignal(extraction({ outcome: 'interested', truckAvailable: null }));
    expect(sig.viable).toBe(false);
    // Unconfirmed facts are dropped, not passed through.
    expect(sig.equipmentType).toBeNull();
    expect(sig.pickupAvailability).toBeNull();
  });

  it('never treats a non-interested outcome as viable', () => {
    for (const outcome of ['not_interested', 'no_truck', 'no_answer', 'voicemail'] as const) {
      expect(reduceToCoverageSignal(extraction({ outcome, truckAvailable: true })).viable).toBe(false);
    }
  });

  it('flags opt-out and wrong-contact for the caller to honour', () => {
    expect(reduceToCoverageSignal(extraction({ outcome: 'opt_out' })).optedOut).toBe(true);
    expect(reduceToCoverageSignal(extraction({ outcome: 'wrong_dispatcher' })).wrongContact).toBe(true);
    expect(reduceToCoverageSignal(extraction({ isCorrectDispatcher: false })).wrongContact).toBe(true);
  });
});
