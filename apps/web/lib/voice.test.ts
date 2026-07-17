import { describe, it, expect } from 'vitest';
import { isViable, outcomeTone, summarizeExtraction, type CarrierCallView } from './voice';

function view(overrides: Partial<CarrierCallView['extraction']> = {}): CarrierCallView {
  return {
    id: 'call-1',
    status: 'completed',
    outcome: 'interested',
    correlationId: 'corr-1',
    startedAt: '2026-07-17T15:00:00.000Z',
    completedAt: '2026-07-17T15:03:00.000Z',
    extraction: {
      outcome: 'interested',
      truckAvailable: true,
      equipmentType: 'dry_van',
      pickupAvailability: '2026-07-20T08:00:00-05:00',
      isCorrectDispatcher: true,
      followUpChannel: 'sms',
      confidence: 0.9,
      ...overrides,
    },
  };
}

describe('outcomeTone', () => {
  it('maps interested to success and declines to danger', () => {
    expect(outcomeTone('interested')).toBe('success');
    expect(outcomeTone('no_truck')).toBe('danger');
    expect(outcomeTone('opt_out')).toBe('danger');
    expect(outcomeTone('voicemail')).toBe('warn');
    expect(outcomeTone(null)).toBe('neutral');
  });
});

describe('isViable', () => {
  it('is true only for interested + confirmed truck', () => {
    expect(isViable(view())).toBe(true);
    expect(isViable(view({ truckAvailable: null }))).toBe(false);
    expect(isViable(view({ outcome: 'not_interested', truckAvailable: true }))).toBe(false);
  });
});

describe('summarizeExtraction', () => {
  it('renders yes/no/unclear rows and a confidence percentage', () => {
    const rows = Object.fromEntries(summarizeExtraction(view().extraction!));
    expect(rows['Truck available']).toBe('Yes');
    expect(rows['Equipment']).toBe('dry_van');
    expect(rows['Right dispatcher']).toBe('Yes');
    expect(rows['Follow-up']).toBe('SMS');
    expect(rows['Confidence']).toBe('90%');
  });

  it('shows Unclear for null booleans and — for missing values', () => {
    const rows = Object.fromEntries(
      summarizeExtraction(view({ truckAvailable: null, equipmentType: null, followUpChannel: 'none' }).extraction!),
    );
    expect(rows['Truck available']).toBe('Unclear');
    expect(rows['Equipment']).toBe('—');
    expect(rows['Follow-up']).toBe('—');
  });
});
