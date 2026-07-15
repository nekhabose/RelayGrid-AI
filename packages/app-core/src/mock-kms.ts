import type { KmsProvider } from '@relaygrid/domain';

/**
 * Deterministic in-memory KMS for the reference flow and tests (spec §32.1 /
 * §44.4). It models envelope encryption WITHOUT real crypto: a data key is
 * "wrapped" as an opaque blob derived from the customer KEK reference, and
 * encrypt/decrypt run a reversible keystream keyed by (KEK ref + wrapped DEK)
 * with a MAC. The security-relevant property is preserved for tests: decrypting
 * with a different KEK reference (i.e. a revoked / rotated-away customer key)
 * fails the MAC and throws — exactly the CMK guarantee. A production adapter
 * swaps this for AWS KMS / GCP KMS / Azure Key Vault behind the same interface.
 */
export class MockKms implements KmsProvider {
  private counter = 0;

  generateDataKey(kekRef: string): { wrappedDek: string } {
    this.counter += 1;
    return { wrappedDek: `wdek:${strHash(kekRef).toString(16)}:${this.counter}` };
  }

  encrypt(kekRef: string, wrappedDek: string, plaintext: string): string {
    const dek = deriveDek(kekRef, wrappedDek);
    const body = xorBase64(plaintext, dek);
    const mac = strHash(`${dek}::${plaintext}`).toString(16);
    return `${mac}.${body}`;
  }

  decrypt(kekRef: string, wrappedDek: string, ciphertext: string): string {
    const dek = deriveDek(kekRef, wrappedDek);
    const dot = ciphertext.indexOf('.');
    const mac = ciphertext.slice(0, dot);
    const body = ciphertext.slice(dot + 1);
    const plaintext = xorBase64Decode(body, dek);
    if (strHash(`${dek}::${plaintext}`).toString(16) !== mac) {
      throw new Error('KMS decrypt failed: key material mismatch (customer KEK revoked or wrong version)');
    }
    return plaintext;
  }
}

function deriveDek(kekRef: string, wrappedDek: string): string {
  return `${kekRef}::${wrappedDek}`;
}

function strHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function xorBase64(plaintext: string, key: string): string {
  const pt = Buffer.from(plaintext, 'utf8');
  const out = Buffer.alloc(pt.length);
  for (let i = 0; i < pt.length; i += 1) {
    out[i] = (pt[i] ?? 0) ^ key.charCodeAt(i % key.length);
  }
  return out.toString('base64');
}

function xorBase64Decode(body: string, key: string): string {
  const buf = Buffer.from(body, 'base64');
  const out = Buffer.alloc(buf.length);
  for (let i = 0; i < buf.length; i += 1) {
    out[i] = (buf[i] ?? 0) ^ key.charCodeAt(i % key.length);
  }
  return out.toString('utf8');
}
