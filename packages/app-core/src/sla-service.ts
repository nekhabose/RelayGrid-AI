import { NotFoundError, type MutableRepository, type RequestContext } from '@relaygrid/contracts';
import {
  assessDrReadiness,
  computeSlaCompliance,
  createSlaTarget,
  updateSlaTarget,
  type DrObservation,
  type DrReadinessResult,
  type DrTarget,
  type SlaComplianceResult,
  type SlaMeasurement,
  type SlaTarget,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface SlaServiceDeps extends ServiceDeps {
  slaTargets: MutableRepository<SlaTarget>;
}

export interface DefineSlaInput {
  tier: string;
  uptimeObjective: number;
  latencyP95Ms: number;
  supportResponseMins: number;
}

/**
 * Enterprise SLA & DR readiness service (spec §33.1/§33.4 / plan Phase 5). Stores
 * a tenant's contracted SLA target (a per-tenant singleton) and evaluates
 * supplied measurement windows against it deterministically; assesses DR
 * readiness from RPO/RTO/region observations. Defining an SLA requires
 * `sla:read` here for simplicity of the enterprise read surface; evaluation is
 * read-only. In production the measurements arrive from the observability
 * pipeline (§35) rather than the request body.
 */
export class SlaService {
  constructor(private readonly deps: SlaServiceDeps) {}

  private now(): string {
    return this.deps.clock.now().toISOString();
  }

  async defineTarget(ctx: RequestContext, input: DefineSlaInput): Promise<SlaTarget> {
    return withSpan('SlaService.defineTarget', async () => {
      authorize(ctx, 'sla:read', ctx.tenantId);
      const existing = await this.deps.slaTargets.findById(ctx, ctx.tenantId);
      const payload = { tenantId: ctx.tenantId, ...input, now: this.now() };
      const target = existing ? updateSlaTarget(existing, payload) : createSlaTarget(payload);
      if (existing) {
        await this.deps.slaTargets.update(ctx, target, existing.version);
      } else {
        await this.deps.slaTargets.insert(ctx, target);
      }
      await audit(this.deps, ctx, {
        action: 'sla.define',
        resourceType: 'sla_target',
        resourceId: ctx.tenantId,
        outcome: 'success',
        metadata: { tier: target.tier, uptimeObjective: target.uptimeObjective },
      });
      return target;
    });
  }

  async getTarget(ctx: RequestContext): Promise<SlaTarget | null> {
    authorize(ctx, 'sla:read', ctx.tenantId);
    return this.deps.slaTargets.findById(ctx, ctx.tenantId);
  }

  /** Evaluate a measurement window against the contracted target (§33.1). */
  async evaluate(ctx: RequestContext, measurement: SlaMeasurement): Promise<SlaComplianceResult> {
    return withSpan('SlaService.evaluate', async () => {
      authorize(ctx, 'sla:read', ctx.tenantId);
      const target = await this.deps.slaTargets.findById(ctx, ctx.tenantId);
      if (!target) throw new NotFoundError('no SLA target defined for tenant');
      const result = computeSlaCompliance(target, measurement);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'sla.evaluated',
          aggregateId: ctx.tenantId,
          aggregateType: 'sla_target',
          payload: { compliant: result.compliant, errorBudgetConsumed: result.errorBudgetConsumed },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'sla.evaluate',
        resourceType: 'sla_target',
        resourceId: ctx.tenantId,
        outcome: result.compliant ? 'success' : 'failure',
        reason: result.compliant ? 'within SLA' : result.breaches.join('; '),
        metadata: { breaches: result.breaches.length },
      });
      return result;
    });
  }

  /** Assess multi-region disaster-recovery readiness (§33.4). */
  async drReadiness(
    ctx: RequestContext,
    input: { target: DrTarget; observation: DrObservation },
  ): Promise<DrReadinessResult> {
    return withSpan('SlaService.drReadiness', async () => {
      authorize(ctx, 'sla:read', ctx.tenantId);
      const result = assessDrReadiness(input.target, input.observation);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'dr.assessed',
          aggregateId: ctx.tenantId,
          aggregateType: 'dr_readiness',
          payload: { level: result.level },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'dr.assess',
        resourceType: 'dr_readiness',
        resourceId: ctx.tenantId,
        outcome: result.level === 'not_ready' ? 'failure' : 'success',
        reason: result.reasons.join('; ') || 'ready',
        metadata: { level: result.level },
      });
      return result;
    });
  }
}
