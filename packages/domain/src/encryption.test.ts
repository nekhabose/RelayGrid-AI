import { describe, it, expect } from 'vitest';
import { NotFoundError, ValidationError } from '@relaygrid/contracts';
import {
  activeKey,
  createKeyRing,
  isRotationDue,
  keyVersion,
  rotateKeyRing,
  summarizeKeyRing,
} from './encryption';

const NOW = '2026-07-15T00:00:00.000Z';

function ring() {
  return createKeyRing({
    tenantId: 't1',
    provider: 'aws_kms',
    kekRef: 'arn:aws:kms:us-east-1:111:key/abc',
    rotationIntervalDays: 90,
    wrappedDek: 'wrapped-dek-1',
    now: NOW,
  });
}

describe('customer-managed key ring (§32.1)', () => {
  it('creates a ring with one active version and stores only a KEK reference', () => {
    const r = ring();
    expect(r.activeVersion).toBe(1);
    expect(r.versions).toHaveLength(1);
    expect(activeKey(r).wrappedDek).toBe('wrapped-dek-1');
    expect(r.kekRef).toContain('arn:aws:kms');
  });

  it('rejects a missing KEK reference or DEK', () => {
    expect(() =>
      createKeyRing({ tenantId: 't1', provider: 'mock', kekRef: '', wrappedDek: 'd', now: NOW }),
    ).toThrow(ValidationError);
    expect(() =>
      createKeyRing({ tenantId: 't1', provider: 'mock', kekRef: 'k', wrappedDek: '', now: NOW }),
    ).toThrow(ValidationError);
  });

  it('retains old versions on rotation so old ciphertext stays decryptable', () => {
    const r1 = ring();
    const r2 = rotateKeyRing(r1, 'wrapped-dek-2', '2026-10-20T00:00:00.000Z');
    expect(r2.activeVersion).toBe(2);
    expect(r2.versions).toHaveLength(2);
    expect(activeKey(r2).wrappedDek).toBe('wrapped-dek-2');
    // Version 1 retained and marked retired — decryption of old data still works.
    const v1 = keyVersion(r2, 1);
    expect(v1.state).toBe('retired');
    expect(v1.retiredAt).toBe('2026-10-20T00:00:00.000Z');
    expect(v1.wrappedDek).toBe('wrapped-dek-1');
    expect(r2.version).toBe(2);
  });

  it('throws for an unknown key version', () => {
    expect(() => keyVersion(ring(), 99)).toThrow(NotFoundError);
  });

  it('reports rotation due past the interval', () => {
    const r = ring();
    expect(isRotationDue(r, '2026-08-01T00:00:00.000Z')).toBe(false); // ~17 days
    expect(isRotationDue(r, '2026-11-01T00:00:00.000Z')).toBe(true); // >90 days
  });

  it('summarizes without leaking key material', () => {
    const s = summarizeKeyRing(ring(), NOW);
    expect(s).toMatchObject({ provider: 'aws_kms', activeVersion: 1, totalVersions: 1, rotationDue: false });
    expect(JSON.stringify(s)).not.toContain('wrapped-dek');
  });
});
