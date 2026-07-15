import {
  NotFoundError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  createReview,
  decideReview,
  type EscalationTrigger,
  type ReviewKind,
  type ReviewRequest,
  type ReviewStatus,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface ReviewServiceDeps extends ServiceDeps {
  reviews: MutableRepository<ReviewRequest>;
}

export interface RaiseReviewInput {
  kind: ReviewKind;
  loadId: string;
  triggers: EscalationTrigger[];
  context?: Record<string, unknown>;
}

export interface DecideReviewInput {
  approve: boolean;
  approvedRateCents?: number;
}

/**
 * Human-in-the-loop approval queue (spec §24.3 / plan Epic 1.9). The agent
 * *raises* reviews when a deterministic escalation trigger fires (§24.1); a human
 * *decides* them. Deciding is guarded by `reviews:decide` and an optimistic
 * version check, so two operators can never approve the same review twice. A
 * decision emits `review.completed`, which the cover-load Temporal workflow
 * consumes as the human-approval signal it is waiting on.
 */
export class ReviewService {
  constructor(private readonly deps: ReviewServiceDeps) {}

  /**
   * Raise a pending review from within an agent flow. No extra permission gate —
   * the surrounding action (e.g. cover-load) is already authorized; raising the
   * escalation is a system step, and every field is captured on the audit trail.
   */
  async raise(ctx: RequestContext, input: RaiseReviewInput): Promise<ReviewRequest> {
    return withSpan('ReviewService.raise', async () => {
      const review = createReview({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        kind: input.kind,
        loadId: input.loadId,
        triggers: input.triggers,
        now: this.deps.clock.now().toISOString(),
        context: input.context,
      });
      await this.deps.reviews.insert(ctx, review);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'review.requested',
          aggregateId: review.id,
          aggregateType: 'review',
          payload: { loadId: review.loadId, kind: review.kind, triggers: review.triggers },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'review.raise',
        resourceType: 'review',
        resourceId: review.id,
        outcome: 'success',
        metadata: { loadId: review.loadId, kind: review.kind, triggers: review.triggers },
      });
      return review;
    });
  }

  async list(ctx: RequestContext, filter: { status?: ReviewStatus } = {}): Promise<ReviewRequest[]> {
    authorize(ctx, 'reviews:decide', ctx.tenantId);
    const all = await this.deps.reviews.list(ctx);
    const rows = filter.status ? all.filter((r) => r.status === filter.status) : all;
    // Oldest-first so the queue is worked in arrival order.
    return rows.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  }

  async get(ctx: RequestContext, id: string): Promise<ReviewRequest | null> {
    authorize(ctx, 'reviews:decide', ctx.tenantId);
    return this.deps.reviews.findById(ctx, id);
  }

  /** Approve or reject a pending review (spec §24.3). */
  async decide(ctx: RequestContext, id: string, input: DecideReviewInput): Promise<ReviewRequest> {
    return withSpan('ReviewService.decide', async () => {
      authorize(ctx, 'reviews:decide', ctx.tenantId);
      const current = await this.deps.reviews.findById(ctx, id);
      if (!current) throw new NotFoundError(`review ${id} not found`);

      // decideReview throws ConflictError (→409) if it is no longer pending.
      const decided = decideReview(current, {
        approve: input.approve,
        decidedBy: ctx.userId,
        now: this.deps.clock.now().toISOString(),
        approvedRateCents: input.approvedRateCents,
      });
      await this.deps.reviews.update(ctx, decided, current.version);

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'review.completed',
          aggregateId: decided.id,
          aggregateType: 'review',
          payload: {
            loadId: decided.loadId,
            status: decided.status,
            approvedRateCents: decided.approvedRateCents,
          },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'review.decide',
        resourceType: 'review',
        resourceId: decided.id,
        outcome: 'success',
        metadata: {
          loadId: decided.loadId,
          status: decided.status,
          approvedRateCents: decided.approvedRateCents,
        },
      });
      return decided;
    });
  }
}
