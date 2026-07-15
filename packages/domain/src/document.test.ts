import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import { createLoad, type Load } from './load';
import {
  applyClassification,
  buildStorageKey,
  createDocument,
  isProofOfDelivery,
  markDuplicate,
  markScanned,
  validateDocumentAgainstLoad,
  type NewDocumentInput,
} from './document';

const NOW = '2026-07-15T09:00:00.000Z';

function docInput(overrides: Partial<NewDocumentInput> = {}): NewDocumentInput {
  return {
    id: 'd1',
    tenantId: 't1',
    type: 'proof_of_delivery',
    channel: 'mobile_upload',
    filename: 'pod scan.pdf',
    contentType: 'application/pdf',
    sizeBytes: 12000,
    checksum: 'abc123',
    loadId: 'l1',
    shipmentId: 's1',
    now: NOW,
    ...overrides,
  };
}

function load(): Load {
  return createLoad({
    id: 'l1',
    tenantId: 't1',
    reference: 'REF-1',
    source: 'tms',
    equipment: 'dry_van',
    commodity: 'freight',
    weightLbs: 40000,
    pickup: { kind: 'pickup', city: 'Chicago', state: 'IL', location: { lat: 41.85, lng: -87.65 }, windowStart: '2026-07-16T08:00:00.000Z', windowEnd: '2026-07-16T16:00:00.000Z' },
    delivery: { kind: 'delivery', city: 'Dallas', state: 'TX', location: { lat: 32.78, lng: -96.8 }, windowStart: '2026-07-18T08:00:00.000Z', windowEnd: '2026-07-18T16:00:00.000Z' },
    targetRate: { cents: 190000, currency: 'USD' },
    maxRate: { cents: 250000, currency: 'USD' },
    createdBy: 'u1',
    now: NOW,
  });
}

describe('document management (§22)', () => {
  it('creates a document with a tenant-prefixed, sanitized storage key', () => {
    const d = createDocument(docInput());
    expect(d.status).toBe('received');
    expect(d.storageKey).toBe('t1/documents/d1/pod_scan.pdf');
    expect(d.malwareScanned).toBe(false);
  });

  it('builds isolation-safe keys that never collide across tenants', () => {
    expect(buildStorageKey('t1', 'd1', 'a.pdf')).not.toBe(buildStorageKey('t2', 'd1', 'a.pdf'));
  });

  it('rejects invalid type/channel/checksum', () => {
    expect(() => createDocument(docInput({ type: 'nope' }))).toThrow(ValidationError);
    expect(() => createDocument(docInput({ channel: 'carrier_pigeon' }))).toThrow(ValidationError);
    expect(() => createDocument(docInput({ checksum: '' }))).toThrow(ValidationError);
  });

  it('quarantines a document that fails malware scan', () => {
    const d = markScanned(createDocument(docInput()), false, NOW);
    expect(d.status).toBe('quarantined');
    expect(d.malwareScanned).toBe(true);
  });

  it('classifies a document and flags low-confidence extraction for human correction', () => {
    const clean = markScanned(createDocument(docInput()), true, NOW);
    const high = applyClassification(clean, { type: 'proof_of_delivery', confidence: 0.95 }, NOW);
    expect(high.status).toBe('classified');
    expect(high.extractionFlagged).toBe(false);

    const low = applyClassification(clean, { type: 'proof_of_delivery', confidence: 0.4 }, NOW);
    expect(low.status).toBe('flagged');
    expect(low.extractionFlagged).toBe(true);
  });

  it('marks a duplicate document (§22.3 dedupe)', () => {
    const d = markDuplicate(createDocument(docInput({ id: 'd2' })), 'd1', NOW);
    expect(d.status).toBe('duplicate');
    expect(d.duplicateOf).toBe('d1');
  });

  it('validates a document against its expected load', () => {
    const clean = markScanned(createDocument(docInput()), true, NOW);
    const ok = applyClassification(clean, { type: 'proof_of_delivery', confidence: 0.95, extraction: { reference: 'REF-1' } }, NOW);
    expect(validateDocumentAgainstLoad(ok, load())).toEqual([]);

    const mismatch = applyClassification(clean, { type: 'proof_of_delivery', confidence: 0.95, extraction: { reference: 'WRONG' } }, NOW);
    expect(validateDocumentAgainstLoad(mismatch, load())).toHaveLength(1);
  });

  it('recognizes a proof of delivery from its classification', () => {
    const clean = markScanned(createDocument(docInput({ type: 'bill_of_lading' })), true, NOW);
    const reclassified = applyClassification(clean, { type: 'proof_of_delivery', confidence: 0.9 }, NOW);
    expect(isProofOfDelivery(reclassified)).toBe(true);
  });
});
