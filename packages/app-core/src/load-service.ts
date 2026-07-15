import {
  NotFoundError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  createLoad,
  loadStateMachine,
  reviseLoad,
  type Load,
  type LoadStatus,
  type NewLoadInput,
  type RevisableLoadFields,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface LoadServiceDeps extends ServiceDeps {
  loads: MutableRepository<Load>;
}

export interface CreateLoadInput
  extends Omit<NewLoadInput, 'id' | 'tenantId' | 'createdBy' | 'now'> {
  idempotencyKey: string;
}

/**
 * Load management (spec §11 / plan Epic 1.3). Follows the Phase 0 guarded flow:
 * auth → idempotency → domain (validate) → repository → event → audit. The load
 * lifecycle state machine lives in the domain and is enforced on every
 * transition with an optimistic version check.
 */
export class LoadService {
  constructor(private readonly deps: LoadServiceDeps) {}

  async create(
    ctx: RequestContext,
    input: CreateLoadInput,
  ): Promise<{ loadId: string; replayed: boolean }> {
    return withSpan('LoadService.create', async () => {
      try {
        authorize(ctx, 'loads:create', ctx.tenantId);
      } catch (err) {
        await audit(this.deps, ctx, {
          action: 'load.create',
          resourceType: 'load',
          resourceId: null,
          outcome: 'denied',
          reason: err instanceof Error ? err.message : 'denied',
        });
        throw err;
      }

      const { value, replayed } = await this.deps.idempotency.remember(
        ctx.tenantId,
        input.idempotencyKey,
        async () => {
          const load = createLoad({
            ...input,
            id: this.deps.ids.uuid(),
            tenantId: ctx.tenantId,
            createdBy: ctx.userId,
            now: this.deps.clock.now().toISOString(),
          });
          await this.deps.loads.insert(ctx, load);
          await this.deps.events.publish(
            buildEnvelope(this.deps.ids, this.deps.clock, {
              ctx,
              type: 'load.created',
              aggregateId: load.id,
              aggregateType: 'load',
              payload: { reference: load.reference, equipment: load.equipment },
            }),
          );
          await audit(this.deps, ctx, {
            action: 'load.create',
            resourceType: 'load',
            resourceId: load.id,
            outcome: 'success',
            metadata: { reference: load.reference },
          });
          return { loadId: load.id };
        },
      );
      return { ...value, replayed };
    });
  }

  async get(ctx: RequestContext, id: string): Promise<Load | null> {
    authorize(ctx, 'loads:read', ctx.tenantId);
    return this.deps.loads.findById(ctx, id);
  }

  async list(ctx: RequestContext): Promise<Load[]> {
    authorize(ctx, 'loads:read', ctx.tenantId);
    return this.deps.loads.list(ctx);
  }

  /** Advance the load lifecycle through the domain state machine (§11.4). */
  async transition(ctx: RequestContext, id: string, to: LoadStatus): Promise<Load> {
    authorize(ctx, 'loads:create', ctx.tenantId);
    const load = await this.requireLoad(ctx, id);
    loadStateMachine.assertTransition(load.status, to); // throws InvalidTransitionError
    const next: Load = {
      ...load,
      status: to,
      version: load.version + 1,
      updatedAt: this.deps.clock.now().toISOString(),
    };
    const saved = await this.deps.loads.update(ctx, next, load.version);
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: to === 'open' ? 'load.opened' : 'load.updated',
        aggregateId: id,
        aggregateType: 'load',
        payload: { from: load.status, to },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'load.transition',
      resourceType: 'load',
      resourceId: id,
      outcome: 'success',
      metadata: { from: load.status, to },
    });
    return saved;
  }

  /** Apply a revision, recording the §11.5 version record on the event/audit trail. */
  async revise(
    ctx: RequestContext,
    id: string,
    patch: RevisableLoadFields,
    reason: string,
  ): Promise<Load> {
    authorize(ctx, 'loads:create', ctx.tenantId);
    const load = await this.requireLoad(ctx, id);
    const { load: revised, revision } = reviseLoad(load, patch, {
      author: ctx.userId,
      source: 'manual',
      reason,
      now: this.deps.clock.now().toISOString(),
    });
    if (!revision) return load;
    const saved = await this.deps.loads.update(ctx, revised, load.version);
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'load.revised',
        aggregateId: id,
        aggregateType: 'load',
        payload: { version: revision.version, changes: revision.changes, reason },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'load.revise',
      resourceType: 'load',
      resourceId: id,
      outcome: 'success',
      metadata: { version: revision.version, changedFields: revision.changes.map((c) => c.field) },
    });
    return saved;
  }

  private async requireLoad(ctx: RequestContext, id: string): Promise<Load> {
    const load = await this.deps.loads.findById(ctx, id);
    if (!load) throw new NotFoundError(`load ${id} not found`);
    return load;
  }
}
