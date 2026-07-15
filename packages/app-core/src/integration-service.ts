import {
  NotFoundError,
  ValidationError,
  type MutableRepository,
  type Repository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  createIntegration,
  isRetryable,
  setIntegrationEnabled,
  verifyWebhook,
  type ErrorCategory,
  type Integration,
  type IntegrationCall,
  type IntegrationCallStatus,
  type IntegrationHealth,
  type WebhookVerification,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface IntegrationServiceDeps extends ServiceDeps {
  integrations: MutableRepository<Integration>;
  /** Append-only integration event log (spec §25.4). */
  calls: Repository<IntegrationCall>;
}

export interface RegisterIntegrationInput {
  category: string;
  provider: string;
  credentialsRef?: string | null;
  webhookSecretRef?: string | null;
  mappingConfig?: Record<string, string>;
}

export interface RecordCallInput {
  integrationId: string;
  operation: string;
  requestId: string;
  status: IntegrationCallStatus;
  retryCount?: number;
  errorCategory?: ErrorCategory;
  requestMeta?: Record<string, unknown>;
  responseMeta?: Record<string, unknown>;
}

/**
 * Integration platform (spec §25 / plan Phase 2). Manages tenant connectors and
 * the integration event log — the uniform contract every external system plugs
 * into. Registration/enablement is gated by `integrations:manage`; connectors
 * record calls under `integrations:sync`. Every external interaction lands in the
 * append-only, redacted event log (§25.4), and dead-lettered calls are queryable
 * for replay (§25.2).
 */
export class IntegrationService {
  constructor(private readonly deps: IntegrationServiceDeps) {}

  async register(ctx: RequestContext, input: RegisterIntegrationInput): Promise<Integration> {
    return withSpan('IntegrationService.register', async () => {
      authorize(ctx, 'integrations:manage', ctx.tenantId);
      const integration = createIntegration({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        category: input.category,
        provider: input.provider,
        credentialsRef: input.credentialsRef,
        webhookSecretRef: input.webhookSecretRef,
        mappingConfig: input.mappingConfig,
        now: this.deps.clock.now().toISOString(),
      });
      await this.deps.integrations.insert(ctx, integration);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'integration.registered',
          aggregateId: integration.id,
          aggregateType: 'integration',
          payload: { category: integration.category, provider: integration.provider },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'integration.register',
        resourceType: 'integration',
        resourceId: integration.id,
        outcome: 'success',
        metadata: { category: integration.category, provider: integration.provider },
      });
      return integration;
    });
  }

  async setEnabled(ctx: RequestContext, id: string, enabled: boolean): Promise<Integration> {
    authorize(ctx, 'integrations:manage', ctx.tenantId);
    const current = await this.requireIntegration(ctx, id);
    const next = setIntegrationEnabled(current, enabled, this.deps.clock.now().toISOString());
    const saved = await this.deps.integrations.update(ctx, next, current.version);
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: enabled ? 'integration.enabled' : 'integration.disabled',
        aggregateId: id,
        aggregateType: 'integration',
        payload: { provider: current.provider },
      }),
    );
    await audit(this.deps, ctx, {
      action: enabled ? 'integration.enable' : 'integration.disable',
      resourceType: 'integration',
      resourceId: id,
      outcome: 'success',
    });
    return saved;
  }

  async get(ctx: RequestContext, id: string): Promise<Integration | null> {
    authorize(ctx, 'integrations:manage', ctx.tenantId);
    return this.deps.integrations.findById(ctx, id);
  }

  async list(ctx: RequestContext): Promise<Integration[]> {
    authorize(ctx, 'integrations:manage', ctx.tenantId);
    return this.deps.integrations.list(ctx);
  }

  /**
   * Append a row to the integration event log (§25.4) and update the connector's
   * health from the outcome. Called by connectors on every external interaction;
   * a `dead_lettered` status additionally emits an event for the DLQ dashboard.
   */
  async recordCall(ctx: RequestContext, input: RecordCallInput): Promise<IntegrationCall> {
    authorize(ctx, 'integrations:sync', ctx.tenantId);
    const errorCategory = input.errorCategory ?? (input.status === 'success' ? 'none' : 'unknown');
    const call: IntegrationCall = {
      id: this.deps.ids.uuid(),
      tenantId: ctx.tenantId,
      integrationId: input.integrationId,
      provider: '',
      operation: input.operation,
      requestId: input.requestId,
      correlationId: ctx.correlationId,
      occurredAt: this.deps.clock.now().toISOString(),
      status: input.status,
      retryCount: input.retryCount ?? 0,
      errorCategory,
      requestMeta: input.requestMeta ?? {},
      responseMeta: input.responseMeta ?? {},
    };
    const integration = await this.deps.integrations.findById(ctx, input.integrationId);
    if (integration) {
      call.provider = integration.provider;
      await this.updateHealth(ctx, integration, input.status, errorCategory);
    }
    await this.deps.calls.insert(ctx, call);
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: input.status === 'dead_lettered' ? 'integration.dead_lettered' : 'integration.call_logged',
        aggregateId: input.integrationId,
        aggregateType: 'integration',
        payload: { operation: input.operation, status: input.status, errorCategory },
      }),
    );
    return call;
  }

  /** Every logged call for a connector, oldest-first (the §25.4 event log). */
  async listCalls(ctx: RequestContext, integrationId?: string): Promise<IntegrationCall[]> {
    authorize(ctx, 'integrations:manage', ctx.tenantId);
    const all = await this.deps.calls.list(ctx);
    const rows = integrationId ? all.filter((c) => c.integrationId === integrationId) : all;
    return rows.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  }

  /** Dead-lettered calls awaiting replay (§25.2). */
  async listDeadLetters(ctx: RequestContext): Promise<IntegrationCall[]> {
    authorize(ctx, 'integrations:manage', ctx.tenantId);
    return (await this.deps.calls.list(ctx)).filter((c) => c.status === 'dead_lettered');
  }

  /**
   * Verify an inbound webhook (§25.3) against a connector's secret, with replay
   * protection backed by the event log (a delivery id already logged is a
   * duplicate). Schema validation is layered by the caller after this passes.
   */
  async verifyInboundWebhook(
    ctx: RequestContext,
    integrationId: string,
    input: { signature: string; timestampMs: number; rawBody: string; deliveryId: string; secret: string; toleranceMs?: number },
  ): Promise<WebhookVerification> {
    const seenIds = new Set((await this.deps.calls.list(ctx)).map((c) => c.requestId));
    return verifyWebhook({
      secret: input.secret,
      signature: input.signature,
      timestampMs: input.timestampMs,
      rawBody: input.rawBody,
      nowMs: this.deps.clock.now().getTime(),
      toleranceMs: input.toleranceMs,
      deliveryId: input.deliveryId,
      seen: (id) => seenIds.has(id),
    });
  }

  private async updateHealth(
    ctx: RequestContext,
    integration: Integration,
    status: IntegrationCallStatus,
    errorCategory: ErrorCategory,
  ): Promise<void> {
    const health: IntegrationHealth =
      status === 'success'
        ? 'healthy'
        : status === 'dead_lettered'
          ? 'down'
          : isRetryable(errorCategory)
            ? 'degraded'
            : 'down';
    const next: Integration = {
      ...integration,
      health,
      lastCallAt: this.deps.clock.now().toISOString(),
      lastErrorCategory: status === 'success' ? null : errorCategory,
      version: integration.version + 1,
    };
    try {
      await this.deps.integrations.update(ctx, next, integration.version);
    } catch {
      // Best-effort health update; a concurrent write wins and is itself logged.
    }
  }

  private async requireIntegration(ctx: RequestContext, id: string): Promise<Integration> {
    const found = await this.deps.integrations.findById(ctx, id);
    if (!found) throw new NotFoundError(`integration ${id} not found`);
    return found;
  }
}

/** Guard used before ingesting through a connector: it must exist and be enabled. */
export function assertEnabled(integration: Integration | null, id: string): Integration {
  if (!integration) throw new NotFoundError(`integration ${id} not found`);
  if (integration.status !== 'enabled') {
    throw new ValidationError(`integration ${id} is not enabled (status: ${integration.status})`);
  }
  return integration;
}
