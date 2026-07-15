import {
  NotFoundError,
  ValidationError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  createBrokerConfig,
  type BrokerConfig,
  type NewBrokerConfigInput,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface BrokerConfigServiceDeps extends ServiceDeps {
  brokerConfigs: MutableRepository<BrokerConfig>;
}

/** Fields a caller may set; identity/version are owned by the service/tenant. */
export type BrokerConfigInput = Omit<NewBrokerConfigInput, 'id' | 'tenantId'>;

/**
 * Broker onboarding & configuration (spec §9 / plan Epic 1.1). Config is a
 * singleton per tenant — its row id IS the tenantId — so every autonomous action
 * (matching, outreach, negotiation, booking) reads one authoritative policy for
 * rate ceilings, margins, approval thresholds, disclosure, business hours, and
 * availability freshness. Updates are optimistically versioned (§18.4) so a
 * concurrent edit cannot silently clobber another.
 */
export class BrokerConfigService {
  constructor(private readonly deps: BrokerConfigServiceDeps) {}

  async get(ctx: RequestContext, options: { required?: boolean } = {}): Promise<BrokerConfig | null> {
    authorize(ctx, 'broker_config:manage', ctx.tenantId);
    const config = await this.deps.brokerConfigs.findById(ctx, ctx.tenantId);
    if (!config && options.required) throw new NotFoundError('broker configuration not set');
    return config;
  }

  /**
   * Create the tenant's config if absent, otherwise replace it (version bump).
   * Idempotent per (tenant, version) — the same PUT replayed with an unchanged
   * config produces no new event.
   */
  async upsert(ctx: RequestContext, input: BrokerConfigInput): Promise<BrokerConfig> {
    return withSpan('BrokerConfigService.upsert', async () => {
      authorize(ctx, 'broker_config:manage', ctx.tenantId);
      const existing = await this.deps.brokerConfigs.findById(ctx, ctx.tenantId);
      const next = this.build(ctx, input, existing);

      if (existing) {
        await this.deps.brokerConfigs.update(ctx, next, existing.version);
      } else {
        await this.deps.brokerConfigs.insert(ctx, next);
      }

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'broker_config.updated',
          aggregateId: next.id,
          aggregateType: 'broker_config',
          payload: { version: next.version, legalName: next.legalName },
        }),
      );
      await audit(this.deps, ctx, {
        action: existing ? 'broker_config.update' : 'broker_config.create',
        resourceType: 'broker_config',
        resourceId: next.id,
        outcome: 'success',
        metadata: { version: next.version },
      });
      return next;
    });
  }

  /** Build the next config, validating domain invariants (→ 400 on failure). */
  private build(
    ctx: RequestContext,
    input: BrokerConfigInput,
    existing: BrokerConfig | null,
  ): BrokerConfig {
    let base: BrokerConfig;
    try {
      base = createBrokerConfig({ ...input, id: ctx.tenantId, tenantId: ctx.tenantId });
    } catch (err) {
      throw new ValidationError(err instanceof Error ? err.message : 'invalid broker configuration');
    }
    // Preserve the singleton id and advance the optimistic version on replace.
    return existing ? { ...base, version: existing.version + 1 } : base;
  }
}
