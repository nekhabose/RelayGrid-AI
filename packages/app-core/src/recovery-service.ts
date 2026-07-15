import {
  NotFoundError,
  ValidationError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import { loadStateMachine, type Load, type LoadStatus } from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import type { BookingStore } from './booking-store';
import { audit, type ServiceDeps } from './service-context';
import type { MatchingService } from './matching-service';
import type { ReviewService } from './review-service';

export interface RecoveryServiceDeps extends ServiceDeps {
  loads: MutableRepository<Load>;
  bookings: BookingStore;
  matchingService: MatchingService;
  reviews: ReviewService;
}

export interface RecoverInput {
  loadId: string;
  /** The fallen carrier's truck, whose reservation should be released. */
  availabilityId?: string;
  carrierId?: string;
  reason?: string;
}

export interface RecoverResult {
  loadId: string;
  status: 'rematching' | 'escalated';
  replacementCandidates: number;
  reviewId?: string;
}

/** Load statuses a carrier can fall off from (after being committed). */
const FALLOFF_FROM: LoadStatus[] = ['reserved', 'booked', 'dispatched'];

/**
 * Re-cover automation (spec §27.3 carrier-falloff workflow / plan Phase 4). When
 * a committed carrier falls off, this orchestrates the deterministic recovery:
 * mark falloff → release the reservation → notify the broker → restart matching →
 * contact replacements → escalate if none. It reuses the Phase 1 matching engine
 * and reservation store, and starts the durable `recoverLoadWorkflow` so retries
 * and waits survive restarts. When no replacement candidate exists, it raises a
 * human review rather than silently leaving the load uncovered (§24.1).
 */
export class RecoveryService {
  constructor(private readonly deps: RecoveryServiceDeps) {}

  async recover(ctx: RequestContext, input: RecoverInput): Promise<RecoverResult> {
    return withSpan('RecoveryService.recover', async () => {
      authorize(ctx, 'recovery:manage', ctx.tenantId);
      const load = await this.deps.loads.findById(ctx, input.loadId);
      if (!load) throw new NotFoundError(`load ${input.loadId} not found`);
      if (!FALLOFF_FROM.includes(load.status)) {
        throw new ValidationError('Load cannot fall off from its current status', [
          `status ${load.status} is not one of ${FALLOFF_FROM.join(', ')}`,
        ]);
      }

      // Step 1–2: mark falloff and move the load back to a coverable status via
      // the requires_review waypoint, then release the fallen truck's lock.
      await this.markFalloff(ctx, load);
      if (input.availabilityId) {
        await this.deps.bookings.releaseReservation(ctx, input.availabilityId);
        await this.deps.events.publish(
          buildEnvelope(this.deps.ids, this.deps.clock, {
            ctx,
            type: 'reservation.released',
            aggregateId: input.availabilityId,
            aggregateType: 'reservation',
            payload: { loadId: input.loadId, reason: input.reason ?? 'carrier_falloff' },
          }),
        );
      }

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'carrier.fell_off',
          aggregateId: input.loadId,
          aggregateType: 'load',
          payload: { carrierId: input.carrierId ?? null, reason: input.reason ?? null },
        }),
      );
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'recovery.started',
          aggregateId: input.loadId,
          aggregateType: 'load',
          payload: { availabilityId: input.availabilityId ?? null },
        }),
      );

      // Step 4–6: restart matching to find replacement candidates.
      const matches = await this.deps.matchingService.generate(ctx, input.loadId);
      const eligible = matches.filter(
        (m) => m.eligible && m.availabilityId !== input.availabilityId,
      );

      // Start the durable re-cover workflow (retries/waits survive restarts).
      await this.deps.workflows.start(
        'recoverLoadWorkflow',
        { tenantId: ctx.tenantId, loadId: input.loadId, correlationId: ctx.correlationId },
        { workflowId: `recover-${input.loadId}`, tenantId: ctx.tenantId, correlationId: ctx.correlationId },
      );

      let reviewId: string | undefined;
      let status: RecoverResult['status'] = 'rematching';
      if (eligible.length === 0) {
        // No replacement capacity — escalate to a human rather than leave the
        // load silently uncovered.
        const review = await this.deps.reviews.raise(ctx, {
          kind: 'autonomous_override',
          loadId: input.loadId,
          triggers: ['tool_failure'],
          context: { reason: 'no replacement candidates after falloff', fell: input.carrierId },
        });
        reviewId = review.id;
        status = 'escalated';
      }

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'recovery.rematched',
          aggregateId: input.loadId,
          aggregateType: 'load',
          payload: { replacementCandidates: eligible.length, escalated: status === 'escalated' },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'recovery.recover',
        resourceType: 'load',
        resourceId: input.loadId,
        outcome: 'success',
        reason: input.reason ?? 'carrier_falloff',
        metadata: { replacementCandidates: eligible.length, status, reviewId },
      });

      return { loadId: input.loadId, status, replacementCandidates: eligible.length, reviewId };
    });
  }

  /** Walk the load from its committed status back to `sourcing` (§11.4). */
  private async markFalloff(ctx: RequestContext, load: Load): Promise<void> {
    const review: Load = {
      ...load,
      status: loadStateMachine.assertTransition(load.status, 'requires_review'),
      version: load.version + 1,
      updatedAt: this.deps.clock.now().toISOString(),
    };
    await this.deps.loads.update(ctx, review, load.version);
    const sourcing: Load = {
      ...review,
      status: loadStateMachine.assertTransition(review.status, 'sourcing'),
      version: review.version + 1,
      updatedAt: this.deps.clock.now().toISOString(),
    };
    await this.deps.loads.update(ctx, sourcing, review.version);
  }
}
