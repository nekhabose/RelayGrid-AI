import type {
  AuditRecord,
  AuditSink,
  Clock,
  EventBus,
  IdempotencyStore,
  IdGenerator,
  Logger,
  RequestContext,
  WorkflowClient,
} from '@relaygrid/contracts';
import { buildAuditRecord } from '@relaygrid/observability';

/**
 * The common adapter bag every Phase 1 command service depends on — the same
 * shape PingService established in Phase 0. Services receive only these ports, so
 * the composition root can swap in Postgres / SQS / Temporal without touching
 * feature code.
 */
export interface ServiceDeps {
  events: EventBus;
  workflows: WorkflowClient;
  audit: AuditSink;
  idempotency: IdempotencyStore;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}

/** Write a success/failure/denied audit record (spec §8.6) from a service. */
export async function audit(
  deps: ServiceDeps,
  ctx: RequestContext,
  input: {
    action: string;
    resourceType: string;
    resourceId: string | null;
    outcome: AuditRecord['outcome'];
    reason?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await deps.audit.record(
    buildAuditRecord(deps.ids, deps.clock, {
      tenantId: ctx.tenantId,
      correlationId: ctx.correlationId,
      actorId: ctx.userId,
      actorType: ctx.actorType,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      outcome: input.outcome,
      reason: input.reason ?? null,
      metadata: input.metadata ?? {},
    }),
  );
}
