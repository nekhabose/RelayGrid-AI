import { NotFoundError, type MutableRepository, type RequestContext } from '@relaygrid/contracts';
import {
  assessLiquidity,
  buildMatchGraph,
  dedupeNewestWins,
  recommendRate,
  type Carrier,
  type LiquidityAssessment,
  type Load,
  type MarketTruck,
  type MatchContext,
  type MatchGraph,
  type RateRecommendation,
  type TruckAvailability,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { RelationshipService } from './relationship-service';

export interface MarketplaceServiceDeps extends ServiceDeps {
  loads: MutableRepository<Load>;
  carriers: MutableRepository<Carrier>;
  availability: MutableRepository<TruckAvailability>;
  relationships: RelationshipService;
}

/** Load statuses that represent live, coverable demand in the marketplace. */
const OPEN_STATUSES = new Set(['open', 'matching', 'sourcing', 'negotiating']);

export interface MarketplaceOptions {
  freshnessMaxAgeMs?: number;
  maxRiskScore?: number;
}

/**
 * Two-sided marketplace service (spec §42 Phase 4, §18/§36.2). Assembles the
 * shared match graph, deterministic rate recommendations (from lane history), and
 * liquidity reads — all reusing the Phase 1 matching scorer and the Phase 4
 * relationship graph. No rate is ever invented by a model; it is derived from
 * observed data and clamped to the load's own authority (§26.7).
 */
export class MarketplaceService {
  constructor(private readonly deps: MarketplaceServiceDeps) {}

  private matchContext(options: MarketplaceOptions = {}): MatchContext {
    return {
      nowMs: this.deps.clock.now().getTime(),
      freshnessMaxAgeMs: options.freshnessMaxAgeMs ?? 4 * 60 * 60 * 1000,
      maxRiskScore: options.maxRiskScore ?? 0.6,
    };
  }

  private async openLoads(ctx: RequestContext): Promise<Load[]> {
    return (await this.deps.loads.list(ctx)).filter((l) => OPEN_STATUSES.has(l.status));
  }

  private async availableTrucks(ctx: RequestContext): Promise<MarketTruck[]> {
    const carriers = await this.deps.carriers.list(ctx);
    const byId = new Map(carriers.map((c) => [c.id, c]));
    const avails = dedupeNewestWins(await this.deps.availability.list(ctx)).filter(
      (a) => a.status === 'available',
    );
    const trucks: MarketTruck[] = [];
    for (const availability of avails) {
      const carrier = byId.get(availability.carrierId);
      if (carrier) trucks.push({ carrier, availability });
    }
    return trucks;
  }

  /** Build the shared match graph across all open loads and available trucks. */
  async matchGraph(ctx: RequestContext, options: MarketplaceOptions = {}): Promise<MatchGraph> {
    return withSpan('MarketplaceService.matchGraph', async () => {
      authorize(ctx, 'marketplace:read', ctx.tenantId);
      const loads = await this.openLoads(ctx);
      const trucks = await this.availableTrucks(ctx);
      const graph = buildMatchGraph(loads, trucks, this.matchContext(options));

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'marketplace.graph_built',
          aggregateId: ctx.tenantId,
          aggregateType: 'marketplace',
          payload: graph.stats,
        }),
      );
      await audit(this.deps, ctx, {
        action: 'marketplace.match_graph',
        resourceType: 'marketplace',
        resourceId: null,
        outcome: 'success',
        metadata: graph.stats,
      });
      return graph;
    });
  }

  /**
   * Recommend a rate for a load from its lane's booked-rate history (§3.2),
   * clamped to the load's authority. Falls back to the load target when the lane
   * has too little history.
   */
  async recommendRateForLoad(
    ctx: RequestContext,
    loadId: string,
    options: { minObservations?: number } = {},
  ): Promise<RateRecommendation & { loadId: string; laneObservations: number }> {
    return withSpan('MarketplaceService.recommendRate', async () => {
      authorize(ctx, 'marketplace:read', ctx.tenantId);
      const load = await this.deps.loads.findById(ctx, loadId);
      if (!load) throw new NotFoundError(`load ${loadId} not found`);

      const lane = await this.deps.relationships.getLane(ctx, {
        originState: load.pickup.state,
        destState: load.delivery.state,
        equipment: load.equipment,
      });
      const rec = recommendRate(
        { targetRateCents: load.targetRate.cents, maxRateCents: load.maxRate.cents },
        lane,
        options,
      );

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'rate.recommended',
          aggregateId: loadId,
          aggregateType: 'load',
          payload: { recommendedCents: rec.recommendedCents, basis: rec.basis, confidence: rec.confidence },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'marketplace.rate_recommend',
        resourceType: 'load',
        resourceId: loadId,
        outcome: 'success',
        metadata: { recommendedCents: rec.recommendedCents, basis: rec.basis },
      });
      return { ...rec, loadId, laneObservations: lane?.observations ?? 0 };
    });
  }

  /**
   * Read marketplace liquidity for a lane slice (or the whole tenant). Drives the
   * trust control that disables autonomous rate concessions when supply is tight.
   */
  async liquidity(
    ctx: RequestContext,
    filter: { originState?: string; destState?: string; equipment?: string } = {},
  ): Promise<LiquidityAssessment> {
    authorize(ctx, 'marketplace:read', ctx.tenantId);
    const originState = filter.originState?.trim().toUpperCase();
    const destState = filter.destState?.trim().toUpperCase();
    const equipment = filter.equipment?.trim().toLowerCase();

    const loads = (await this.openLoads(ctx)).filter(
      (l) =>
        (!originState || l.pickup.state === originState) &&
        (!destState || l.delivery.state === destState) &&
        (!equipment || l.equipment === equipment),
    );
    const trucks = (await this.availableTrucks(ctx)).filter(
      (t) =>
        (!originState || t.availability.originState === originState) &&
        (!equipment || t.availability.equipment === equipment),
    );
    return assessLiquidity({ openLoads: loads.length, availableTrucks: trucks.length });
  }
}
