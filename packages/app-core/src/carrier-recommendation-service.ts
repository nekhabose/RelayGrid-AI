import {
  NotFoundError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  applyOfferCounter,
  applyOfferStatus,
  createCarrierOffer,
  decideCounter,
  rankLoadsForCarrier,
  type Carrier,
  type CarrierLoadRecommendation,
  type CarrierOffer,
  type Load,
  type MatchContext,
  type NegotiationDecision,
  type NegotiationPolicy,
  type NegotiationState,
  type TruckAvailability,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { ReviewService } from './review-service';

export interface CarrierRecommendationServiceDeps extends ServiceDeps {
  offers: MutableRepository<CarrierOffer>;
  loads: MutableRepository<Load>;
  carriers: MutableRepository<Carrier>;
  availability: MutableRepository<TruckAvailability>;
  reviews: ReviewService;
}

/** Load statuses still coverable — eligible to recommend to a carrier. */
const COVERABLE_STATUSES = new Set(['open', 'matching', 'sourcing', 'negotiating']);

export interface MakeOfferInput {
  carrierId: string;
  loadId: string;
  availabilityId: string;
  channel: string;
  offeredRateCents: number;
}

/**
 * Carrier-facing recommendations, offers, and carrier-initiated negotiation
 * (spec §13 inverted for the carrier side, §18 / plan Phase 3 Epic 3.3). Ranking
 * reuses the deterministic matching scorer and negotiation reuses the SAME
 * `decideCounter` policy the broker side uses — an offer rate is never invented
 * by a model (§26.7), and a carrier ask beyond authority escalates to a human.
 */
export class CarrierRecommendationService {
  constructor(private readonly deps: CarrierRecommendationServiceDeps) {}

  /** Recommend coverable open loads for a carrier's available truck (§13). */
  async recommend(
    ctx: RequestContext,
    input: { carrierId: string; availabilityId: string; options?: { freshnessMaxAgeMs?: number; maxRiskScore?: number } },
  ): Promise<CarrierLoadRecommendation[]> {
    return withSpan('CarrierRecommendationService.recommend', async () => {
      authorize(ctx, 'matching:run', ctx.tenantId);
      const carrier = await this.deps.carriers.findById(ctx, input.carrierId);
      if (!carrier) throw new NotFoundError(`carrier ${input.carrierId} not found`);
      const availability = await this.deps.availability.findById(ctx, input.availabilityId);
      if (!availability) throw new NotFoundError(`availability ${input.availabilityId} not found`);

      const loads = (await this.deps.loads.list(ctx)).filter((l) => COVERABLE_STATUSES.has(l.status));
      const matchCtx: MatchContext = {
        nowMs: this.deps.clock.now().getTime(),
        freshnessMaxAgeMs: input.options?.freshnessMaxAgeMs ?? 4 * 60 * 60 * 1000,
        maxRiskScore: input.options?.maxRiskScore ?? 0.6,
      };
      const results = rankLoadsForCarrier(loads, carrier, availability, matchCtx);
      const eligible = results.filter((r) => r.eligible).length;

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'recommendation.generated',
          aggregateId: input.carrierId,
          aggregateType: 'carrier',
          payload: { availabilityId: input.availabilityId, candidates: results.length, eligible },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'recommendation.generate',
        resourceType: 'carrier',
        resourceId: input.carrierId,
        outcome: 'success',
        metadata: { candidates: results.length, eligible },
      });
      return results;
    });
  }

  /** Send an opening offer for a load to a carrier (§18.1). */
  async makeOffer(ctx: RequestContext, input: MakeOfferInput): Promise<CarrierOffer> {
    return withSpan('CarrierRecommendationService.makeOffer', async () => {
      authorize(ctx, 'negotiation:manage', ctx.tenantId);
      const offer = createCarrierOffer({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        carrierId: input.carrierId,
        loadId: input.loadId,
        availabilityId: input.availabilityId,
        channel: input.channel,
        offeredRateCents: input.offeredRateCents,
        now: this.deps.clock.now().toISOString(),
      });
      await this.deps.offers.insert(ctx, offer);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'offer.sent',
          aggregateId: offer.id,
          aggregateType: 'offer',
          payload: { carrierId: offer.carrierId, loadId: offer.loadId, offeredRateCents: offer.offeredRateCents },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'offer.send',
        resourceType: 'offer',
        resourceId: offer.id,
        outcome: 'success',
        metadata: { carrierId: offer.carrierId, loadId: offer.loadId },
      });
      return offer;
    });
  }

  /**
   * Process a carrier counter on an offer through the deterministic negotiation
   * policy (§18.3). Accept within authority; escalate to a human above it.
   */
  async carrierCounter(
    ctx: RequestContext,
    offerId: string,
    carrierAskCents: number,
  ): Promise<{ offer: CarrierOffer; decision: NegotiationDecision; reviewId?: string }> {
    return withSpan('CarrierRecommendationService.carrierCounter', async () => {
      authorize(ctx, 'negotiation:manage', ctx.tenantId);
      const current = await this.requireOffer(ctx, offerId);
      const load = await this.deps.loads.findById(ctx, current.loadId);
      if (!load) throw new NotFoundError(`load ${current.loadId} not found`);

      const spread = load.maxRate.cents - load.targetRate.cents;
      const policy: NegotiationPolicy = {
        openingOfferCents: current.offeredRateCents,
        targetCents: load.targetRate.cents,
        maxApprovedCents: load.maxRate.cents,
        maxAutonomousIncrementCents: Math.max(1, Math.round(spread / 4)),
        maxCounters: 3,
        humanApprovalThresholdCents: load.maxRate.cents,
      };
      const state: NegotiationState = {
        status: 'initial_offer_sent',
        round: 0,
        lastBrokerOfferCents: current.offeredRateCents,
        lastCarrierAskCents: current.lastCarrierAskCents,
      };
      const decision = decideCounter(policy, state, carrierAskCents);

      const countered = applyOfferCounter(current, carrierAskCents);
      let finalOffer = countered;
      let reviewId: string | undefined;

      if (decision.type === 'accept') {
        finalOffer = applyOfferStatus(countered, 'accepted', decision.rateCents);
      } else if (decision.type === 'reject') {
        finalOffer = applyOfferStatus(countered, 'declined');
      } else if (decision.type === 'counter') {
        finalOffer = { ...countered, offeredRateCents: decision.rateCents };
      } else {
        // escalate → keep the offer open and raise a human review (§24.1).
        const review = await this.deps.reviews.raise(ctx, {
          kind: 'rate_approval',
          loadId: current.loadId,
          triggers: ['rate_exceeds_authority'],
          context: { offerId: current.id, carrierAskCents, reason: decision.reason },
        });
        reviewId = review.id;
      }

      await this.deps.offers.update(ctx, finalOffer, current.version);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: decision.type === 'accept' ? 'offer.accepted' : 'offer.countered',
          aggregateId: current.id,
          aggregateType: 'offer',
          payload: { decision: decision.type, status: finalOffer.status, offeredRateCents: finalOffer.offeredRateCents },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'offer.counter',
        resourceType: 'offer',
        resourceId: current.id,
        outcome: 'success',
        metadata: { decision: decision.type, reason: decision.reason, reviewId },
      });
      return { offer: finalOffer, decision, reviewId };
    });
  }

  async get(ctx: RequestContext, id: string): Promise<CarrierOffer | null> {
    authorize(ctx, 'negotiation:manage', ctx.tenantId);
    return this.deps.offers.findById(ctx, id);
  }

  async list(ctx: RequestContext, carrierId?: string): Promise<CarrierOffer[]> {
    authorize(ctx, 'negotiation:manage', ctx.tenantId);
    const all = await this.deps.offers.list(ctx);
    return carrierId ? all.filter((o) => o.carrierId === carrierId) : all;
  }

  private async requireOffer(ctx: RequestContext, id: string): Promise<CarrierOffer> {
    const offer = await this.deps.offers.findById(ctx, id);
    if (!offer) throw new NotFoundError(`offer ${id} not found`);
    return offer;
  }
}
