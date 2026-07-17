import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import { AvailabilityCallExtractionSchema, type AvailabilityCallExtraction } from './availability-call';
import {
  attachProviderCall,
  createCarrierCall,
  recordCallOutcome,
  type CarrierCall,
} from './carrier-call';

function newCall(overrides: Partial<Parameters<typeof createCarrierCall>[0]> = {}): CarrierCall {
  return createCarrierCall({
    id: 'call-1',
    tenantId: 'tenant-1',
    loadId: 'load-1',
    carrierId: 'carrier-1',
    availabilityId: 'avail-1',
    correlationId: 'corr-1',
    startedAt: '2026-07-17T15:00:00.000Z',
    ...overrides,
  });
}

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

describe('createCarrierCall', () => {
  it('creates an initiated, versioned, tenant-owned record', () => {
    const c = newCall();
    expect(c.status).toBe('initiated');
    expect(c.purpose).toBe('availability');
    expect(c.direction).toBe('outbound');
    expect(c.outcome).toBeNull();
    expect(c.extraction).toBeNull();
    expect(c.version).toBe(1);
  });

  it('rejects missing required lineage', () => {
    expect(() => newCall({ loadId: '' })).toThrow(ValidationError);
    expect(() => newCall({ correlationId: '' })).toThrow(ValidationError);
  });
});

describe('attachProviderCall', () => {
  it('records the provider call id and bumps the version', () => {
    const c = attachProviderCall(newCall(), 'CA_twilio_sid');
    expect(c.providerCallId).toBe('CA_twilio_sid');
    expect(c.version).toBe(2);
  });
});

describe('recordCallOutcome', () => {
  it('settles a call as completed with its validated extraction', () => {
    const settled = recordCallOutcome(newCall(), extraction(), '2026-07-17T15:03:00.000Z');
    expect(settled.status).toBe('completed');
    expect(settled.outcome).toBe('interested');
    expect(settled.extraction?.equipmentType).toBe('dry_van');
    expect(settled.completedAt).toBe('2026-07-17T15:03:00.000Z');
    expect(settled.version).toBe(2);
  });

  it('settles a no-answer/voicemail into the no_answer state, not completed', () => {
    const settled = recordCallOutcome(newCall(), extraction({ outcome: 'voicemail', truckAvailable: null }), 'x');
    expect(settled.status).toBe('no_answer');
    expect(settled.outcome).toBe('voicemail');
  });

  it('rejects settling an already-terminal call (duplicate webhook)', () => {
    const settled = recordCallOutcome(newCall(), extraction(), '2026-07-17T15:03:00.000Z');
    expect(() => recordCallOutcome(settled, extraction(), '2026-07-17T15:04:00.000Z')).toThrow(ValidationError);
  });
});
