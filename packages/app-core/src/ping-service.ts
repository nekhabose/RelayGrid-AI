import type {
  AuditSink,
  Clock,
  EventBus,
  IdempotencyStore,
  IdGenerator,
  Logger,
  Repository,
  RequestContext,
  WorkflowClient,
} from '@relaygrid/contracts';
import { createPing, type Ping } from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { buildAuditRecord, withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';

export interface PingServiceDeps {
  repository: Repository<Ping>;
  events: EventBus;
  workflows: WorkflowClient;
  audit: AuditSink;
  idempotency: IdempotencyStore;
  ids: IdGenerator;
  clock: Clock;
  logger: Logger;
}

export interface CreatePingInput {
  message: string;
  idempotencyKey: string;
}

export interface CreatePingResult {
  pingId: string;
  workflowId: string;
  replayed: boolean;
}

/**
 * The Phase 0 reference application service. It exercises the full guarded path
 * required by the exit criteria, in order:
 *   auth/policy → idempotency → domain → repository → event → workflow → audit.
 * This is the canonical shape every Phase 1 command service (create load, submit
 * offer, confirm booking) will follow.
 */
export class PingService {
  constructor(private readonly deps: PingServiceDeps) {}

  async create(ctx: RequestContext, input: CreatePingInput): Promise<CreatePingResult> {
    return withSpan('PingService.create', async () => {
      // 1. Authorization (deterministic; never cached, always enforced).
      try {
        authorize(ctx, 'ping:create', ctx.tenantId);
      } catch (err) {
        await this.deps.audit.record(
          buildAuditRecord(this.deps.ids, this.deps.clock, {
            tenantId: ctx.tenantId,
            correlationId: ctx.correlationId,
            actorId: ctx.userId,
            actorType: ctx.actorType,
            action: 'ping.create',
            resourceType: 'ping',
            resourceId: null,
            outcome: 'denied',
            reason: err instanceof Error ? err.message : 'denied',
          }),
        );
        throw err;
      }

      // 2. Idempotency: everything below runs at most once per (tenant, key).
      const { value, replayed } = await this.deps.idempotency.remember(
        ctx.tenantId,
        input.idempotencyKey,
        async () => {
          // 3. Domain: construct the aggregate (validates invariants).
          const ping: Ping = createPing({
            id: this.deps.ids.uuid(),
            tenantId: ctx.tenantId,
            message: input.message,
            createdBy: ctx.userId,
            createdAt: this.deps.clock.now().toISOString(),
          });

          // 4. Persist (tenant-scoped).
          await this.deps.repository.insert(ctx, ping);

          // 5. Emit domain event (production: staged via transactional outbox).
          await this.deps.events.publish(
            buildEnvelope(this.deps.ids, this.deps.clock, {
              ctx,
              type: 'ping.created',
              aggregateId: ping.id,
              aggregateType: 'ping',
              payload: { message: ping.message },
            }),
          );

          // 6. Start the durable workflow (deterministic id → no double-launch).
          const handle = await this.deps.workflows.start(
            'pingWorkflow',
            { pingId: ping.id },
            {
              workflowId: `ping-${ping.id}`,
              tenantId: ctx.tenantId,
              correlationId: ctx.correlationId,
            },
          );

          // 7. Audit the successful action.
          await this.deps.audit.record(
            buildAuditRecord(this.deps.ids, this.deps.clock, {
              tenantId: ctx.tenantId,
              correlationId: ctx.correlationId,
              actorId: ctx.userId,
              actorType: ctx.actorType,
              action: 'ping.create',
              resourceType: 'ping',
              resourceId: ping.id,
              outcome: 'success',
              reason: null,
              metadata: { workflowId: handle.workflowId },
            }),
          );

          return { pingId: ping.id, workflowId: handle.workflowId };
        },
      );

      return { ...value, replayed };
    });
  }

  async get(ctx: RequestContext, id: string): Promise<Ping | null> {
    authorize(ctx, 'ping:read', ctx.tenantId);
    return this.deps.repository.findById(ctx, id);
  }
}
