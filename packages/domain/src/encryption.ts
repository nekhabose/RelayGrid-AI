import type { TenantOwned } from '@relaygrid/contracts';
import { NotFoundError, ValidationError } from '@relaygrid/contracts';

/**
 * Customer-managed encryption keys / envelope encryption (spec §32.1 / plan
 * Phase 5). Enterprise tenants bring their own KMS key (BYOK): RelayGrid stores
 * only a *reference* to the customer's key-encryption key (KEK) and per-version
 * *wrapped* data-encryption keys (DEKs) — never key material. This domain owns
 * the key-ring lifecycle and the invariants that make CMK safe:
 *
 *   - versions are monotonic and RETAINED on rotation, so data written under an
 *     old DEK stays decryptable (losing a version would strand ciphertext);
 *   - exactly one version is active at a time (new writes use it);
 *   - decryption may target any retained version.
 *
 * The actual wrap/unwrap + encrypt/decrypt is delegated to a `KmsProvider` so the
 * customer's KMS (AWS KMS, GCP KMS, Azure Key Vault) holds the KEK; revoking it
 * there revokes RelayGrid's ability to decrypt — the whole point of CMK.
 */

export const KMS_PROVIDERS = ['aws_kms', 'gcp_kms', 'azure_kv', 'mock'] as const;
export type KmsProviderKind = (typeof KMS_PROVIDERS)[number];

export const KEY_STATES = ['active', 'retired'] as const;
export type KeyState = (typeof KEY_STATES)[number];

export interface KeyVersion {
  version: number;
  /** DEK wrapped by the customer KEK (opaque; no plaintext key ever stored). */
  wrappedDek: string;
  state: KeyState;
  createdAt: string;
  retiredAt: string | null;
}

export interface TenantKeyRing extends TenantOwned {
  id: string;
  tenantId: string;
  provider: KmsProviderKind;
  /** Reference (ARN / URI) to the customer-managed KEK — a pointer, not a key. */
  kekRef: string;
  rotationIntervalDays: number;
  activeVersion: number;
  versions: KeyVersion[];
  createdAt: string;
  updatedAt: string;
  rotatedAt: string;
  version: number;
}

/**
 * The KMS seam (spec §44.4). Implemented by an adapter to the customer's KMS in
 * production and by a deterministic mock in tests. `generateDataKey` returns a
 * fresh DEK already wrapped by the KEK; `encrypt`/`decrypt` perform envelope
 * cryptography using a given wrapped DEK.
 */
export interface KmsProvider {
  generateDataKey(kekRef: string): { wrappedDek: string };
  encrypt(kekRef: string, wrappedDek: string, plaintext: string): string;
  decrypt(kekRef: string, wrappedDek: string, ciphertext: string): string;
}

export interface NewKeyRingInput {
  tenantId: string;
  provider: KmsProviderKind;
  kekRef: string;
  rotationIntervalDays?: number;
  /** The first wrapped DEK, produced by the KMS provider. */
  wrappedDek: string;
  now: string;
}

export function createKeyRing(input: NewKeyRingInput): TenantKeyRing {
  const errors: string[] = [];
  if (!input.kekRef.trim()) errors.push('kekRef (customer KEK reference) is required');
  if (!input.wrappedDek.trim()) errors.push('an initial wrapped DEK is required');
  const interval = input.rotationIntervalDays ?? 90;
  if (interval <= 0) errors.push('rotationIntervalDays must be positive');
  if (errors.length) throw new ValidationError('Key ring failed validation', errors);
  return {
    id: input.tenantId,
    tenantId: input.tenantId,
    provider: input.provider,
    kekRef: input.kekRef.trim(),
    rotationIntervalDays: interval,
    activeVersion: 1,
    versions: [{ version: 1, wrappedDek: input.wrappedDek, state: 'active', createdAt: input.now, retiredAt: null }],
    createdAt: input.now,
    updatedAt: input.now,
    rotatedAt: input.now,
    version: 1,
  };
}

/**
 * Rotate the key ring: retire the active version and append a new active one.
 * Old versions are retained (never deleted) so previously-written ciphertext
 * stays decryptable — the core CMK invariant.
 */
export function rotateKeyRing(ring: TenantKeyRing, newWrappedDek: string, now: string): TenantKeyRing {
  if (!newWrappedDek.trim()) {
    throw new ValidationError('Key rotation failed', ['a new wrapped DEK is required']);
  }
  const nextVersion = ring.activeVersion + 1;
  const versions = ring.versions.map((v) =>
    v.version === ring.activeVersion ? { ...v, state: 'retired' as KeyState, retiredAt: now } : v,
  );
  versions.push({ version: nextVersion, wrappedDek: newWrappedDek, state: 'active', createdAt: now, retiredAt: null });
  return { ...ring, activeVersion: nextVersion, versions, updatedAt: now, rotatedAt: now, version: ring.version + 1 };
}

/** The active key version used for new encryption. */
export function activeKey(ring: TenantKeyRing): KeyVersion {
  const key = ring.versions.find((v) => v.version === ring.activeVersion);
  if (!key) throw new NotFoundError(`active key version ${ring.activeVersion} missing`);
  return key;
}

/** A specific retained key version, for decrypting older ciphertext. */
export function keyVersion(ring: TenantKeyRing, version: number): KeyVersion {
  const key = ring.versions.find((v) => v.version === version);
  if (!key) throw new NotFoundError(`key version ${version} not found`);
  return key;
}

/** True when the ring is past its rotation interval (spec §32.1 hygiene). */
export function isRotationDue(ring: TenantKeyRing, now: string): boolean {
  const ageMs = new Date(now).getTime() - new Date(ring.rotatedAt).getTime();
  return ageMs >= ring.rotationIntervalDays * 24 * 3600 * 1000;
}

/** A redacted, secret-free view of the ring for status endpoints. */
export interface KeyRingStatus {
  tenantId: string;
  provider: KmsProviderKind;
  kekRef: string;
  activeVersion: number;
  totalVersions: number;
  rotationIntervalDays: number;
  rotatedAt: string;
  rotationDue: boolean;
}

export function summarizeKeyRing(ring: TenantKeyRing, now: string): KeyRingStatus {
  return {
    tenantId: ring.tenantId,
    provider: ring.provider,
    kekRef: ring.kekRef,
    activeVersion: ring.activeVersion,
    totalVersions: ring.versions.length,
    rotationIntervalDays: ring.rotationIntervalDays,
    rotatedAt: ring.rotatedAt,
    rotationDue: isRotationDue(ring, now),
  };
}
