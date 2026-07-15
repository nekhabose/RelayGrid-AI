import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import { createLoad, reviseLoad, validateLoadInput, type NewLoadInput } from './load';
import { usd } from './primitives';

function input(overrides: Partial<NewLoadInput> = {}): NewLoadInput {
  return {
    id: 'load-1',
    tenantId: 'tenant-a',
    reference: 'REF-100',
    source: 'manual',
    equipment: 'dry_van',
    commodity: 'palletized freight',
    weightLbs: 40_000,
    pickup: {
      kind: 'pickup',
      city: 'Chicago',
      state: 'il',
      location: { lat: 41.85, lng: -87.65 },
      windowStart: '2026-07-15T08:00:00.000Z',
      windowEnd: '2026-07-15T16:00:00.000Z',
    },
    delivery: {
      kind: 'delivery',
      city: 'Dallas',
      state: 'tx',
      location: { lat: 32.78, lng: -96.8 },
      windowStart: '2026-07-17T08:00:00.000Z',
      windowEnd: '2026-07-17T16:00:00.000Z',
    },
    targetRate: usd(1800),
    maxRate: usd(2200),
    createdBy: 'user-1',
    now: '2026-07-14T00:00:00.000Z',
    ...overrides,
  };
}

describe('load creation & validation (§11.3)', () => {
  it('creates a valid draft load and derives distance', () => {
    const load = createLoad(input());
    expect(load.status).toBe('draft');
    expect(load.version).toBe(1);
    expect(load.pickup.state).toBe('IL');
    expect(load.delivery.state).toBe('TX');
    expect(load.distanceMiles).toBeGreaterThan(600); // Chicago→Dallas ≈ 800mi
  });

  it('rejects unknown equipment, bad weight, and inverted rate', () => {
    expect(validateLoadInput(input({ equipment: 'spaceship' }))).toContain(
      'unknown equipment type: spaceship',
    );
    expect(validateLoadInput(input({ weightLbs: 0 }))).toContain('weightLbs must be positive');
    expect(validateLoadInput(input({ weightLbs: 90_000 }))).toContain(
      'weightLbs exceeds legal gross limit (80,000)',
    );
    expect(validateLoadInput(input({ targetRate: usd(2500), maxRate: usd(2200) }))).toContain(
      'maxRate must be greater than or equal to targetRate',
    );
  });

  it('throws ValidationError with issue details on createLoad', () => {
    expect(() => createLoad(input({ reference: '  ' }))).toThrow(ValidationError);
  });
});

describe('load versioning (§11.5)', () => {
  it('records a revision with changed fields, author, source, and reason', () => {
    const load = createLoad(input());
    const { load: revised, revision } = reviseLoad(
      load,
      { targetRate: usd(1900), commodity: 'refrigerated produce' },
      { author: 'user-2', source: 'manual', reason: 'rate correction', now: '2026-07-14T01:00:00.000Z' },
    );
    expect(revised.version).toBe(2);
    expect(revision).not.toBeNull();
    expect(revision!.changes.map((c) => c.field).sort()).toEqual(['commodity', 'targetRate']);
    const rateChange = revision!.changes.find((c) => c.field === 'targetRate')!;
    expect((rateChange.previous as { cents: number }).cents).toBe(180_000);
    expect((rateChange.next as { cents: number }).cents).toBe(190_000);
    expect(revision!.author).toBe('user-2');
    expect(revision!.reason).toBe('rate correction');
  });

  it('is a no-op (no version bump, null revision) when nothing changes', () => {
    const load = createLoad(input());
    const { load: same, revision } = reviseLoad(
      load,
      { commodity: 'palletized freight' },
      { author: 'u', source: 'manual', reason: 'noop', now: '2026-07-14T01:00:00.000Z' },
    );
    expect(same.version).toBe(1);
    expect(revision).toBeNull();
  });

  it('rejects a revision that would make maxRate < targetRate', () => {
    const load = createLoad(input());
    expect(() =>
      reviseLoad(
        load,
        { targetRate: usd(3000) },
        { author: 'u', source: 'manual', reason: 'bad', now: '2026-07-14T01:00:00.000Z' },
      ),
    ).toThrow(ValidationError);
  });
});
