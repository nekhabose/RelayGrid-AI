import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import type { KmsProvider } from '@relaygrid/domain';

/**
 * Real envelope encryption with AES-256-GCM (spec §32.1 / Workstream G2.7). This
 * replaces `MockKms` (XOR keystream + FNV "MAC", which is not cryptography) with
 * authenticated encryption, while keeping the identical `KmsProvider` port so no
 * service changes.
 *
 * Model (mirrors a cloud KMS):
 *  - A 256-bit root key stands in for the cloud KMS master key (in AWS/GCP/Azure
 *    this never leaves the HSM; here it is supplied once at boot).
 *  - Each tenant KEK reference (`kekRef`, an ARN/URI) derives a distinct 256-bit
 *    key-encryption key via HKDF-SHA256(rootKey, salt=kekRef). Rotating/revoking
 *    a customer KEK ⇒ a different kekRef ⇒ a different KEK ⇒ old ciphertext no
 *    longer decrypts, which is the whole CMK guarantee.
 *  - `generateDataKey` mints a random 256-bit DEK and returns it *wrapped* (AES-
 *    256-GCM-encrypted under the KEK). RelayGrid stores only the wrapped DEK.
 *  - `encrypt`/`decrypt` unwrap the DEK (authenticated — a wrong KEK fails the GCM
 *    tag and throws) then AES-256-GCM the payload. Every ciphertext is
 *    `base64(iv‖authTag‖ciphertext)`, so tampering or a wrong key is detected.
 *
 * A production adapter can implement the same port against AWS KMS / GCP KMS /
 * Azure Key Vault (the wrap/unwrap becomes a remote call); the envelope format and
 * the service code are unchanged.
 */
export class AesGcmKms implements KmsProvider {
  private readonly rootKey: Buffer;

  /** @param rootKey 32-byte root key (the cloud-KMS master-key stand-in). */
  constructor(rootKey: Buffer) {
    if (rootKey.length !== 32) {
      throw new Error('AesGcmKms root key must be exactly 32 bytes (256 bits)');
    }
    this.rootKey = rootKey;
  }

  /** Build from a base64 secret (e.g. KMS_ROOT_KEY env). */
  static fromBase64(secret: string): AesGcmKms {
    const key = Buffer.from(secret, 'base64');
    return new AesGcmKms(key);
  }

  private kek(kekRef: string): Buffer {
    // HKDF binds the derived KEK to the customer key reference.
    return Buffer.from(hkdfSync('sha256', this.rootKey, Buffer.from(kekRef), Buffer.from('relaygrid-kek'), 32));
  }

  private static seal(key: Buffer, plaintext: Buffer): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, body]).toString('base64');
  }

  private static open(key: Buffer, sealed: string): Buffer {
    const buf = Buffer.from(sealed, 'base64');
    if (buf.length < 28) throw new Error('KMS: ciphertext too short');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const body = buf.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    // Throws on tag mismatch — wrong KEK/version or tampering.
    return Buffer.concat([decipher.update(body), decipher.final()]);
  }

  generateDataKey(kekRef: string): { wrappedDek: string } {
    const dek = randomBytes(32);
    const wrappedDek = AesGcmKms.seal(this.kek(kekRef), dek);
    return { wrappedDek };
  }

  encrypt(kekRef: string, wrappedDek: string, plaintext: string): string {
    let dek: Buffer;
    try {
      dek = AesGcmKms.open(this.kek(kekRef), wrappedDek);
    } catch {
      throw new Error('KMS encrypt failed: DEK unwrap failed (customer KEK revoked or wrong version)');
    }
    return AesGcmKms.seal(dek, Buffer.from(plaintext, 'utf8'));
  }

  decrypt(kekRef: string, wrappedDek: string, ciphertext: string): string {
    let dek: Buffer;
    try {
      dek = AesGcmKms.open(this.kek(kekRef), wrappedDek);
    } catch {
      throw new Error('KMS decrypt failed: DEK unwrap failed (customer KEK revoked or wrong version)');
    }
    try {
      return AesGcmKms.open(dek, ciphertext).toString('utf8');
    } catch {
      throw new Error('KMS decrypt failed: authentication tag mismatch (wrong key or tampered ciphertext)');
    }
  }
}
