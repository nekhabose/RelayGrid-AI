import { describe, it, expect } from 'vitest';
import { createCarrier, parseCarriersCsv, validateCarrierInput } from './carrier';

let seq = 0;
const nextId = () => `carrier-${(seq += 1)}`;

describe('carrier creation (§10.1–10.3)', () => {
  it('creates a carrier and normalizes operating states', () => {
    const c = createCarrier({
      id: 'c1',
      tenantId: 'tenant-a',
      legalName: 'Acme Trucking',
      mcNumber: '123456',
      equipmentTypes: ['dry_van', 'reefer'],
      operatingStates: ['il', 'tx'],
      createdBy: 'u',
      now: '2026-07-14T00:00:00.000Z',
    });
    expect(c.status).toBe('prospect');
    expect(c.operatingStates).toEqual(['IL', 'TX']);
    expect(c.riskScore).toBeGreaterThanOrEqual(0);
  });

  it('validates MC number and equipment', () => {
    expect(validateCarrierInput({ id: 'c', tenantId: 't', legalName: 'X', mcNumber: 'abc', equipmentTypes: ['dry_van'], operatingStates: [], createdBy: 'u', now: 'n' })).toContain(
      'mcNumber must be 4–8 digits',
    );
    expect(validateCarrierInput({ id: 'c', tenantId: 't', legalName: 'X', mcNumber: '123456', equipmentTypes: [], operatingStates: [], createdBy: 'u', now: 'n' })).toContain(
      'at least one equipment type is required',
    );
  });

  it('marks a carrier blocked at creation when requested', () => {
    const c = createCarrier({ id: 'c', tenantId: 't', legalName: 'X', mcNumber: '1234', equipmentTypes: ['dry_van'], operatingStates: [], blocked: true, createdBy: 'u', now: 'n' });
    expect(c.status).toBe('blocked');
    expect(c.blocked).toBe(true);
  });
});

describe('carrier CSV import (§10.1)', () => {
  it('imports valid rows and reports per-row errors for invalid ones', () => {
    seq = 0;
    const csv = [
      'legal_name,mc_number,dot_number,equipment,operating_states,fleet_size',
      'Acme Trucking,123456,7777,dry_van|reefer,IL|TX,10',
      'Bad Carrier,notanumber,,dry_van,IL,3',
      'No Equipment,222333,,,,1',
    ].join('\n');
    const { carriers, errors } = parseCarriersCsv(csv, { tenantId: 'tenant-a', createdBy: 'u', now: 'n', nextId });
    expect(carriers).toHaveLength(1);
    expect(carriers[0]!.legalName).toBe('Acme Trucking');
    expect(carriers[0]!.equipmentTypes).toEqual(['dry_van', 'reefer']);
    expect(errors).toHaveLength(2);
    expect(errors[0]!.row).toBe(3);
  });

  it('returns nothing for a header-only or empty file', () => {
    expect(parseCarriersCsv('', { tenantId: 't', createdBy: 'u', now: 'n', nextId }).carriers).toHaveLength(0);
    expect(parseCarriersCsv('legal_name,mc_number', { tenantId: 't', createdBy: 'u', now: 'n', nextId }).carriers).toHaveLength(0);
  });
});
