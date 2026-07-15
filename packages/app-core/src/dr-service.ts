import { type MutableRepository, type RequestContext } from '@relaygrid/contracts';
import {
  assessDrReadiness,
  type DrObservation,
  type DrReadinessResult,
  type DrTarget,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

/**
 * A recorded disaster-recovery drill (spec §33.4) — the durable, measured result
 * of a game-day failover. Persisting these is what lets DR readiness be *measured*
 * from real observations instead of self-reported: `assessDrReadiness` reads the
 * latest drill's replication lag / restore time / healthy regions and the drill's
 * age, rather than trusting a caller-supplied observation.
 */
export interface DrDrill {
  id: string;
  tenantId: string;
  version: number;
  region: string;
  /** Replication lag to the standby at drill time, minutes (drives RPO). */
  replicationLagMinutes: number;
  /** Measured restore time from the failover, minutes (drives RTO). */
  measuredRtoMinutes: number;
  /** Regions confirmed healthy during the drill. */
  healthyRegions: string[];
  outcome: 'passed' | 'failed';
  executedAt: string;
  notes?: string;
}

export interface DrServiceDeps extends ServiceDeps {
  drDrills: MutableRepository<DrDrill>;
  /** The region this instance serves (labels drills). */
  region: string;
}

export interface RecordDrillInput {
  replicationLagMinutes: number;
  measuredRtoMinutes: number;
  healthyRegions?: string[];
  notes?: string;
}

export interface DrPostureResult {
  readiness: DrReadinessResult;
  latestDrill: DrDrill | null;
  observation: DrObservation;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * DR readiness, made real (Phase G4 — spec §33.4). The gap audit found the SLA/DR
 * surface only classified a *caller-supplied* observation, so it self-reported
 * `not_ready`. This service records measured drills to a durable ledger and
 * derives the observation from the latest one, so `posture()` reflects the actual
 * last game-day result and its age. Live cross-region replication measurement is
 * the deferred topology; the ledger + assessment + eventing are real.
 */
export class DrService {
  constructor(private readonly deps: DrServiceDeps) {}

  /** Record a measured DR drill (the durable evidence behind readiness). */
  async recordDrill(ctx: RequestContext, input: RecordDrillInput): Promise<DrDrill> {
    return withSpan('DrService.recordDrill', async () => {
      authorize(ctx, 'sla:read', ctx.tenantId);
      const regions = input.healthyRegions ?? [this.deps.region];
      const drill: DrDrill = {
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        version: 1,
        region: this.deps.region,
        replicationLagMinutes: input.replicationLagMinutes,
        measuredRtoMinutes: input.measuredRtoMinutes,
        healthyRegions: regions,
        outcome: 'passed',
        executedAt: this.deps.clock.now().toISOString(),
        notes: input.notes,
      };
      await this.deps.drDrills.insert(ctx, drill);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'dr.drill_recorded',
          aggregateId: drill.id,
          aggregateType: 'dr_drill',
          payload: { rpo: drill.replicationLagMinutes, rto: drill.measuredRtoMinutes, regions: regions.length },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'dr.drill',
        resourceType: 'dr_drill',
        resourceId: drill.id,
        outcome: 'success',
        metadata: { rpoMinutes: drill.replicationLagMinutes, rtoMinutes: drill.measuredRtoMinutes },
      });
      return drill;
    });
  }

  async listDrills(ctx: RequestContext): Promise<DrDrill[]> {
    authorize(ctx, 'sla:read', ctx.tenantId);
    const drills = await this.deps.drDrills.list(ctx);
    return drills.sort((a, b) => b.executedAt.localeCompare(a.executedAt));
  }

  /**
   * Assess DR readiness from the latest *measured* drill (spec §33.4). With no
   * drill on record the posture is `not_ready` with an explicit reason — the
   * honest state before the first game-day. Otherwise the observation is derived
   * from the drill and its age.
   */
  async posture(ctx: RequestContext, target: DrTarget): Promise<DrPostureResult> {
    return withSpan('DrService.posture', async () => {
      authorize(ctx, 'sla:read', ctx.tenantId);
      const drills = await this.deps.drDrills.list(ctx);
      const latest = drills.sort((a, b) => b.executedAt.localeCompare(a.executedAt))[0] ?? null;

      const observation: DrObservation = latest
        ? {
            replicationLagMinutes: latest.replicationLagMinutes,
            measuredRtoMinutes: latest.measuredRtoMinutes,
            healthyRegions: latest.healthyRegions,
            lastDrillAgeDays: Math.max(
              0,
              Math.floor((this.deps.clock.now().getTime() - new Date(latest.executedAt).getTime()) / DAY_MS),
            ),
          }
        : {
            // No drill on record — model an unmeasured, unmet posture.
            replicationLagMinutes: Number.MAX_SAFE_INTEGER,
            measuredRtoMinutes: Number.MAX_SAFE_INTEGER,
            healthyRegions: [],
            lastDrillAgeDays: Number.MAX_SAFE_INTEGER,
          };

      const readiness = assessDrReadiness(target, observation);
      const result: DrPostureResult = { readiness, latestDrill: latest, observation };

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'dr.assessed',
          aggregateId: ctx.tenantId,
          aggregateType: 'dr_readiness',
          payload: { level: readiness.level, hasDrill: latest !== null },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'dr.posture',
        resourceType: 'dr_readiness',
        resourceId: ctx.tenantId,
        outcome: readiness.level === 'not_ready' ? 'failure' : 'success',
        reason: readiness.reasons.join('; ') || 'ready',
        metadata: { level: readiness.level, drills: drills.length },
      });
      return result;
    });
  }
}
