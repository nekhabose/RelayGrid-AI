import type { RequestContext } from '@relaygrid/contracts';
import {
  canContact,
  shouldStop,
  type BusinessHours,
  type CampaignState,
  type OutreachTarget,
  type StopCondition,
  type StopDecision,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export type OutreachServiceDeps = ServiceDeps;

export interface PlanWaveInput {
  loadId: string;
  targets: OutreachTarget[];
  campaign: CampaignState;
  hours: BusinessHours;
  now: Date;
  waveSize: number;
}

export interface PlannedWave {
  /** Targets cleared for contact this wave, in priority order. */
  wave: OutreachTarget[];
  /** Targets held back this wave, each with the protection that blocked it. */
  skipped: { carrierId: string; availabilityId: string; reason: string }[];
}

/**
 * Outreach orchestration engine (spec §14 / plan Epic 1.6). This is the
 * deterministic, idempotent unit a Temporal outreach activity invokes once per
 * wave: given the campaign state and the broker's business hours, it applies the
 * §14.3 contact protections (no duplicate / blocked / opted-out / off-hours
 * contact, no two simultaneous negotiations for one truck), emits an
 * `outreach.started` event, and returns the cleared wave plus the reason each
 * held-back target was skipped. Keeping the pure decision here (and the durable
 * loop in the workflow) is what makes waves, retries, and waits restart-safe.
 */
export class OutreachService {
  constructor(private readonly deps: OutreachServiceDeps) {}

  async planWave(ctx: RequestContext, input: PlanWaveInput): Promise<PlannedWave> {
    return withSpan('OutreachService.planWave', async () => {
      authorize(ctx, 'negotiation:manage', ctx.tenantId);

      const wave: OutreachTarget[] = [];
      const skipped: PlannedWave['skipped'] = [];
      for (const target of input.targets) {
        if (wave.length >= input.waveSize) break;
        const decision = canContact(target, input.campaign, input.hours, input.now);
        if (decision.allowed) {
          wave.push(target);
        } else {
          skipped.push({
            carrierId: target.carrierId,
            availabilityId: target.availabilityId,
            reason: decision.reason ?? 'not eligible',
          });
        }
      }

      if (wave.length > 0) {
        await this.deps.events.publish(
          buildEnvelope(this.deps.ids, this.deps.clock, {
            ctx,
            type: 'outreach.started',
            aggregateId: input.loadId,
            aggregateType: 'load',
            payload: { waveSize: wave.length, skipped: skipped.length },
          }),
        );
      }
      await audit(this.deps, ctx, {
        action: 'outreach.plan_wave',
        resourceType: 'load',
        resourceId: input.loadId,
        outcome: 'success',
        metadata: { contacted: wave.length, skipped: skipped.length },
      });
      return { wave, skipped };
    });
  }

  /** Campaign stop conditions (spec §14.4) — booked, cancelled, paused, exhausted, or past the pickup window. */
  evaluateStop(campaign: CampaignState, condition: StopCondition, nowMs: number): StopDecision {
    return shouldStop(campaign, condition, nowMs);
  }
}
