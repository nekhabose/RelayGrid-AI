import type { MutableRepository, RequestContext } from '@relaygrid/contracts';
import {
  createAvailability,
  dedupeNewestWins,
  type NewAvailabilityInput,
  type TruckAvailability,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface AvailabilityServiceDeps extends ServiceDeps {
  availability: MutableRepository<TruckAvailability>;
}

export interface PostAvailabilityInput extends Omit<NewAvailabilityInput, 'id' | 'tenantId'> {
  idempotencyKey: string;
}

/**
 * Truck availability (spec §12 / plan Epic 1.4). Postings carry a hard
 * expiration; reads deduplicate newest-supersedes-older so a stale posting never
 * shadows a fresh one (§12.4).
 */
export class AvailabilityService {
  constructor(private readonly deps: AvailabilityServiceDeps) {}

  async post(
    ctx: RequestContext,
    input: PostAvailabilityInput,
  ): Promise<{ availabilityId: string; replayed: boolean }> {
    return withSpan('AvailabilityService.post', async () => {
      authorize(ctx, 'availability:manage', ctx.tenantId);
      const { value, replayed } = await this.deps.idempotency.remember(
        ctx.tenantId,
        input.idempotencyKey,
        async () => {
          const availability = createAvailability({
            ...input,
            id: this.deps.ids.uuid(),
            tenantId: ctx.tenantId,
          });
          await this.deps.availability.insert(ctx, availability);
          await this.deps.events.publish(
            buildEnvelope(this.deps.ids, this.deps.clock, {
              ctx,
              type: 'availability.posted',
              aggregateId: availability.id,
              aggregateType: 'availability',
              payload: { carrierId: availability.carrierId, equipment: availability.equipment },
            }),
          );
          await audit(this.deps, ctx, {
            action: 'availability.post',
            resourceType: 'availability',
            resourceId: availability.id,
            outcome: 'success',
          });
          return { availabilityId: availability.id };
        },
      );
      return { ...value, replayed };
    });
  }

  async get(ctx: RequestContext, id: string): Promise<TruckAvailability | null> {
    authorize(ctx, 'availability:manage', ctx.tenantId);
    return this.deps.availability.findById(ctx, id);
  }

  /** All availability for the tenant, deduplicated newest-wins (§12.4). */
  async listActive(ctx: RequestContext): Promise<TruckAvailability[]> {
    authorize(ctx, 'availability:manage', ctx.tenantId);
    const all = await this.deps.availability.list(ctx);
    return dedupeNewestWins(all);
  }
}
