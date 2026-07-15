import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import { createLoad, type Load } from './load';
import { mapTmsLoad, reconcileTmsLoad, type TmsLoadPayload } from './tms';

const NOW = '2026-07-15T09:00:00.000Z';

function payload(overrides: Partial<TmsLoadPayload> = {}): TmsLoadPayload {
  return {
    externalId: 'TMS-1001',
    reference: 'REF-1001',
    equipment: 'V',
    commodity: 'canned goods',
    weightLbs: 42000,
    pickup: { city: 'Chicago', state: 'IL', lat: 41.85, lng: -87.65, windowStart: '2026-07-16T08:00:00.000Z', windowEnd: '2026-07-16T16:00:00.000Z' },
    delivery: { city: 'Dallas', state: 'TX', lat: 32.78, lng: -96.8, windowStart: '2026-07-18T08:00:00.000Z', windowEnd: '2026-07-18T16:00:00.000Z' },
    targetRateUsd: 1900,
    maxRateUsd: 2500,
    ...overrides,
  };
}

function loadFrom(norm: ReturnType<typeof mapTmsLoad>, status: Load['status'] = 'open'): Load {
  const load = createLoad({
    id: 'l1',
    tenantId: 't1',
    reference: norm.reference,
    source: 'tms',
    equipment: norm.equipment,
    commodity: norm.commodity,
    weightLbs: norm.weightLbs,
    hazmat: norm.hazmat,
    teamRequired: norm.teamRequired,
    pickup: norm.pickup,
    delivery: norm.delivery,
    targetRate: norm.targetRate,
    maxRate: norm.maxRate,
    createdBy: 'integration-service',
    now: NOW,
  });
  return { ...load, status };
}

describe('TMS load mapping (§25.2)', () => {
  it('translates provider equipment codes via mapping config', () => {
    const norm = mapTmsLoad(payload({ equipment: 'V' }), { V: 'dry_van', R: 'reefer' });
    expect(norm.equipment).toBe('dry_van');
    expect(norm.externalId).toBe('TMS-1001');
    expect(norm.targetRate.cents).toBe(190000);
  });

  it('passes through unmapped codes (createLoad remains the validation choke point)', () => {
    const norm = mapTmsLoad(payload({ equipment: 'reefer' }), {});
    expect(norm.equipment).toBe('reefer');
  });

  it('defaults the reference to the external id when absent', () => {
    const norm = mapTmsLoad(payload({ reference: undefined }));
    expect(norm.reference).toBe('TMS-1001');
  });

  it('rejects a payload missing its external id', () => {
    expect(() => mapTmsLoad(payload({ externalId: '' }))).toThrow(ValidationError);
  });
});

describe('TMS reconciliation (§45.6 source-of-truth)', () => {
  it('reports in-sync when internal matches TMS', () => {
    const norm = mapTmsLoad(payload(), { V: 'dry_van' });
    const load = loadFrom(norm, 'open');
    const res = reconcileTmsLoad(load, norm);
    expect(res.inSync).toBe(true);
    expect(res.recommendation).toBe('none');
  });

  it('recommends updating the mirror when the load is still uncommitted', () => {
    const norm = mapTmsLoad(payload(), { V: 'dry_van' });
    const load = loadFrom(norm, 'open');
    const changed = mapTmsLoad(payload({ weightLbs: 44000, targetRateUsd: 2000 }), { V: 'dry_van' });
    const res = reconcileTmsLoad(load, changed);
    expect(res.inSync).toBe(false);
    expect(res.recommendation).toBe('update_internal');
    expect(res.drift.map((d) => d.field)).toEqual(expect.arrayContaining(['weightLbs', 'targetRate']));
  });

  it('flags a conflict when a committed (booked) load diverges from TMS', () => {
    const norm = mapTmsLoad(payload(), { V: 'dry_van' });
    const load = loadFrom(norm, 'booked');
    const changed = mapTmsLoad(payload({ maxRateUsd: 2600 }), { V: 'dry_van' });
    const res = reconcileTmsLoad(load, changed);
    expect(res.inSync).toBe(false);
    expect(res.recommendation).toBe('flag_conflict');
  });
});
