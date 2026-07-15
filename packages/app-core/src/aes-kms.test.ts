import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AesGcmKms } from './aes-kms';

/**
 * G2.7 proof: real AES-256-GCM envelope encryption. Unlike the XOR/FNV mock, this
 * is authenticated cryptography — the CMK guarantee (a revoked/rotated-away KEK
 * cannot decrypt) is enforced by the GCM tag, not a hand-rolled checksum.
 */
describe('AesGcmKms — real envelope encryption (G2.7)', () => {
  const root = randomBytes(32);
  const kms = new AesGcmKms(root);
  const kekRef = 'arn:aws:kms:us-east-1:acct:key/abc';

  it('round-trips a value through wrap → encrypt → decrypt', () => {
    const { wrappedDek } = kms.generateDataKey(kekRef);
    const ct = kms.encrypt(kekRef, wrappedDek, 'bank-routing-021000021');
    expect(ct).not.toContain('bank-routing');
    expect(kms.decrypt(kekRef, wrappedDek, ct)).toBe('bank-routing-021000021');
  });

  it('produces non-deterministic ciphertext (fresh IV per encrypt)', () => {
    const { wrappedDek } = kms.generateDataKey(kekRef);
    const a = kms.encrypt(kekRef, wrappedDek, 'same');
    const b = kms.encrypt(kekRef, wrappedDek, 'same');
    expect(a).not.toBe(b);
    expect(kms.decrypt(kekRef, wrappedDek, a)).toBe('same');
    expect(kms.decrypt(kekRef, wrappedDek, b)).toBe('same');
  });

  it('a different KEK reference (revoked/rotated) cannot decrypt', () => {
    const { wrappedDek } = kms.generateDataKey(kekRef);
    const ct = kms.encrypt(kekRef, wrappedDek, 'secret');
    expect(() => kms.decrypt('arn:aws:kms:us-east-1:acct:key/DIFFERENT', wrappedDek, ct)).toThrow(
      /KEK revoked or wrong version/,
    );
  });

  it('a different root key (different master) cannot decrypt', () => {
    const { wrappedDek } = kms.generateDataKey(kekRef);
    const ct = kms.encrypt(kekRef, wrappedDek, 'secret');
    const other = new AesGcmKms(randomBytes(32));
    expect(() => other.decrypt(kekRef, wrappedDek, ct)).toThrow();
  });

  it('detects tampered ciphertext (GCM auth tag)', () => {
    const { wrappedDek } = kms.generateDataKey(kekRef);
    const ct = kms.encrypt(kekRef, wrappedDek, 'secret');
    const buf = Buffer.from(ct, 'base64');
    buf[buf.length - 1] ^= 0xff; // flip a ciphertext bit
    expect(() => kms.decrypt(kekRef, wrappedDek, buf.toString('base64'))).toThrow(/tag mismatch|tampered/);
  });

  it('rejects a non-256-bit root key', () => {
    expect(() => new AesGcmKms(randomBytes(16))).toThrow(/32 bytes/);
  });

  it('fromBase64 builds an equivalent instance', () => {
    const b64 = root.toString('base64');
    const k2 = AesGcmKms.fromBase64(b64);
    const { wrappedDek } = kms.generateDataKey(kekRef);
    const ct = kms.encrypt(kekRef, wrappedDek, 'x');
    // Same root ⇒ interoperable.
    expect(k2.decrypt(kekRef, wrappedDek, ct)).toBe('x');
  });
});
