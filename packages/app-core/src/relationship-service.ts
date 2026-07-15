import { type MutableRepository, type RequestContext } from '@relaygrid/contracts';
import {
  applyRateObservation,
  applyRelationshipOutcome,
  laneKey,
  newCarrierRelationship,
  newLaneStats,
  summarizeLane,
  summarizeRelationship,
  type CarrierRelationship,
  type LaneRateSummary,
  type LaneStats,
  type RelationshipOutcome,
  type RelationshipSummary,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface RelationshipServiceDeps extends ServiceDeps {
  relationships: MutableRepository<CarrierRelationship>;
  lanes: MutableRepository<LaneStats>;
}

export interface RecordOutcomeInput {
  carrierId: string;
  outcome: RelationshipOutcome;
}

export interface RecordRateInput {
  originState: string;
  destState: string;
  equipment: string;
  rateCents: number;
}

/**
 * Relationship memory & lane intelligence (spec §3.2 / plan Phase 4). Builds the
 * two proprietary graphs incrementally and DETERMINISTICALLY from recorded
 * outcomes and booked-rate facts — no model rewrites the memory (§26.7). The
 * marketplace subscribes this service to `booking.confirmed`, `carrier.fell_off`,
 * and `shipment.delivered` so the graphs grow autonomously; the explicit record
 * methods here are the same seam used by those subscriptions and by tests.
 */
export class RelationshipService {
  constructor(private readonly deps: RelationshipServiceDeps) {}

  /** Fold one carrier interaction outcome into the relationship memory. */
  async recordOutcome(ctx: RequestContext, input: RecordOutcomeInput): Promise<CarrierRelationship> {
    return withSpan('RelationshipService.recordOutcome', async () => {
      authorize(ctx, 'carriers:read', ctx.tenantId);
      const now = this.deps.clock.now().toISOString();
      // The relationship id is deterministic per (tenant, carrier) so concurrent
      // recorders converge on one row (create-or-update).
      const id = `rel-${ctx.tenantId}-${input.carrierId}`;
      const existing = await this.deps.relationships.findById(ctx, id);

      let saved: CarrierRelationship;
      if (!existing) {
        const created = applyRelationshipOutcome(
          newCarrierRelationship({ id, tenantId: ctx.tenantId, carrierId: input.carrierId, now }),
          input.outcome,
          now,
        );
        saved = await this.deps.relationships.insert(ctx, created);
      } else {
        const next = applyRelationshipOutcome(existing, input.outcome, now);
        saved = await this.deps.relationships.update(ctx, next, existing.version);
      }

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'relationship.updated',
          aggregateId: input.carrierId,
          aggregateType: 'carrier',
          payload: { outcome: input.outcome, loadsBooked: saved.loadsBooked },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'relationship.update',
        resourceType: 'carrier',
        resourceId: input.carrierId,
        outcome: 'success',
        metadata: { outcome: input.outcome },
      });
      return saved;
    });
  }

  /** Record one booked-rate observation on a lane (§3.2 rate model). */
  async recordRate(ctx: RequestContext, input: RecordRateInput): Promise<LaneStats> {
    return withSpan('RelationshipService.recordRate', async () => {
      authorize(ctx, 'carriers:read', ctx.tenantId);
      const now = this.deps.clock.now().toISOString();
      const id = laneKey(input.originState, input.destState, input.equipment);
      const existing = await this.deps.lanes.findById(ctx, id);

      let saved: LaneStats;
      if (!existing) {
        const created = applyRateObservation(
          newLaneStats({
            tenantId: ctx.tenantId,
            originState: input.originState,
            destState: input.destState,
            equipment: input.equipment,
            now,
          }),
          input.rateCents,
          now,
        );
        saved = await this.deps.lanes.insert(ctx, created);
      } else {
        const next = applyRateObservation(existing, input.rateCents, now);
        saved = await this.deps.lanes.update(ctx, next, existing.version);
      }

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'lane.observed',
          aggregateId: id,
          aggregateType: 'lane',
          payload: { rateCents: Math.round(input.rateCents), observations: saved.observations },
        }),
      );
      return saved;
    });
  }

  async getCarrier(ctx: RequestContext, carrierId: string): Promise<RelationshipSummary | null> {
    authorize(ctx, 'carriers:read', ctx.tenantId);
    const rel = await this.deps.relationships.findById(ctx, `rel-${ctx.tenantId}-${carrierId}`);
    return rel ? summarizeRelationship(rel) : null;
  }

  async getLane(
    ctx: RequestContext,
    input: { originState: string; destState: string; equipment: string },
  ): Promise<LaneRateSummary | null> {
    authorize(ctx, 'carriers:read', ctx.tenantId);
    const lane = await this.deps.lanes.findById(
      ctx,
      laneKey(input.originState, input.destState, input.equipment),
    );
    return lane ? summarizeLane(lane) : null;
  }
}
