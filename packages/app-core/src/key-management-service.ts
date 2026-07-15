import {
  ConflictError,
  NotFoundError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  activeKey,
  createKeyRing,
  keyVersion,
  rotateKeyRing,
  summarizeKeyRing,
  type KeyRingStatus,
  type KmsProvider,
  type KmsProviderKind,
  type TenantKeyRing,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface KeyManagementServiceDeps extends ServiceDeps {
  keyRings: MutableRepository<TenantKeyRing>;
  kms: KmsProvider;
}

/**
 * Customer-managed key service (spec §32.1 / plan Phase 5). Configures a tenant's
 * BYOK key ring, rotates it (retaining old versions so old ciphertext stays
 * decryptable), and performs envelope encrypt/decrypt via the customer's KMS
 * through the `KmsProvider` seam. RelayGrid never stores key material — only a
 * KEK reference and wrapped DEKs — so revoking the KEK in the customer's KMS
 * revokes decryption. All operations require `keys:manage`.
 */
export class KeyManagementService {
  constructor(private readonly deps: KeyManagementServiceDeps) {}

  private now(): string {
    return this.deps.clock.now().toISOString();
  }

  /** Configure the tenant's key ring (BYOK). One ring per tenant. */
  async configureKeyRing(
    ctx: RequestContext,
    input: { provider: KmsProviderKind; kekRef: string; rotationIntervalDays?: number },
  ): Promise<KeyRingStatus> {
    return withSpan('KeyManagementService.configureKeyRing', async () => {
      authorize(ctx, 'keys:manage', ctx.tenantId);
      const existing = await this.deps.keyRings.findById(ctx, ctx.tenantId);
      if (existing) throw new ConflictError('key ring already configured; rotate instead of reconfiguring');
      const { wrappedDek } = this.deps.kms.generateDataKey(input.kekRef);
      const ring = createKeyRing({
        tenantId: ctx.tenantId,
        provider: input.provider,
        kekRef: input.kekRef,
        rotationIntervalDays: input.rotationIntervalDays,
        wrappedDek,
        now: this.now(),
      });
      await this.deps.keyRings.insert(ctx, ring);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'encryption.keyring_configured',
          aggregateId: ctx.tenantId,
          aggregateType: 'key_ring',
          payload: { provider: ring.provider },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'encryption.configure_keyring',
        resourceType: 'key_ring',
        resourceId: ctx.tenantId,
        outcome: 'success',
        metadata: { provider: ring.provider },
      });
      return summarizeKeyRing(ring, this.now());
    });
  }

  /** Rotate the active DEK; the previous version is retained for decryption. */
  async rotate(ctx: RequestContext): Promise<KeyRingStatus> {
    return withSpan('KeyManagementService.rotate', async () => {
      authorize(ctx, 'keys:manage', ctx.tenantId);
      const ring = await this.requireRing(ctx);
      const { wrappedDek } = this.deps.kms.generateDataKey(ring.kekRef);
      const next = rotateKeyRing(ring, wrappedDek, this.now());
      const saved = await this.deps.keyRings.update(ctx, next, ring.version);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'encryption.key_rotated',
          aggregateId: ctx.tenantId,
          aggregateType: 'key_ring',
          payload: { activeVersion: saved.activeVersion },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'encryption.rotate_key',
        resourceType: 'key_ring',
        resourceId: ctx.tenantId,
        outcome: 'success',
        metadata: { activeVersion: saved.activeVersion },
      });
      return summarizeKeyRing(saved, this.now());
    });
  }

  async status(ctx: RequestContext): Promise<KeyRingStatus | null> {
    authorize(ctx, 'keys:manage', ctx.tenantId);
    const ring = await this.deps.keyRings.findById(ctx, ctx.tenantId);
    return ring ? summarizeKeyRing(ring, this.now()) : null;
  }

  /** Envelope-encrypt a value with the active key; returns ciphertext + version. */
  async encrypt(ctx: RequestContext, plaintext: string): Promise<{ ciphertext: string; keyVersion: number }> {
    authorize(ctx, 'keys:manage', ctx.tenantId);
    const ring = await this.requireRing(ctx);
    const key = activeKey(ring);
    const ciphertext = this.deps.kms.encrypt(ring.kekRef, key.wrappedDek, plaintext);
    return { ciphertext, keyVersion: key.version };
  }

  /** Decrypt ciphertext produced under a specific (possibly rotated-away) version. */
  async decrypt(
    ctx: RequestContext,
    input: { ciphertext: string; keyVersion: number },
  ): Promise<{ plaintext: string }> {
    authorize(ctx, 'keys:manage', ctx.tenantId);
    const ring = await this.requireRing(ctx);
    const key = keyVersion(ring, input.keyVersion); // throws NotFoundError if absent
    const plaintext = this.deps.kms.decrypt(ring.kekRef, key.wrappedDek, input.ciphertext);
    return { plaintext };
  }

  private async requireRing(ctx: RequestContext): Promise<TenantKeyRing> {
    const ring = await this.deps.keyRings.findById(ctx, ctx.tenantId);
    if (!ring) throw new NotFoundError('no key ring configured for tenant');
    return ring;
  }
}
