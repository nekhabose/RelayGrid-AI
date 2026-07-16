import type { RequestContext } from '@relaygrid/contracts';
import {
  assessLaunchReadiness,
  type DrTarget,
  type LaunchCriterion,
  type LaunchReadinessResult,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { DrService } from './dr-service';
import type { SlaService } from './sla-service';
import type { ReleaseService } from './release-service';
import type { TenantProvisioningService } from './tenant-provisioning-service';

/**
 * The runtime posture snapshot the composition root supplies — the config that
 * decides whether the deployment shape itself is production-grade (durable backends,
 * real auth, exported telemetry), independent of tenant data.
 */
export interface LaunchPosture {
  environment: string;
  authMode: string;
  repositoryBackend: string;
  eventBackend: string;
  workflowBackend: string;
  observabilityConfigured: boolean;
  drTarget: DrTarget;
}

export interface LaunchReadinessDeps extends ServiceDeps {
  posture: LaunchPosture;
  drService: DrService;
  slaService: SlaService;
  releaseService: ReleaseService;
  provisioningService: TenantProvisioningService;
}

/**
 * Launch readiness (Phase G5 — the production go/no-go). Assembles the launch-gate
 * checklist from **live** signals — DR posture from the latest measured drill, the
 * SLA target, a tested rollback path, the pilot backfill, and the deployment shape —
 * and hands it to the pure `assessLaunchReadiness` for a deterministic go / conditional
 * go / no-go. The decision is reproducible from the checklist: an operator sees exactly
 * which criterion blocks the cutover, and nothing (no model, no gut-feel) flips it
 * silently.
 */
export class LaunchReadinessService {
  constructor(private readonly deps: LaunchReadinessDeps) {}

  async assess(ctx: RequestContext): Promise<LaunchReadinessResult> {
    return withSpan('LaunchReadinessService.assess', async () => {
      authorize(ctx, 'launch:read', ctx.tenantId);
      const p = this.deps.posture;
      const criteria: LaunchCriterion[] = [];

      // Durability — all business state persists in Postgres with RLS (G0).
      criteria.push({
        key: 'durable-persistence',
        description: 'Business state persists durably (Postgres + RLS)',
        category: 'durability',
        status: p.repositoryBackend === 'postgres' ? 'pass' : 'warn',
        detail:
          p.repositoryBackend === 'postgres'
            ? 'Postgres repositories with per-tenant RLS'
            : 'in-memory backend — dev/CI only, not durable',
      });

      // Security — identity must be cryptographically verified, never the mock token (G0.2).
      const authOk = p.authMode !== 'mock';
      criteria.push({
        key: 'verified-identity',
        description: 'Identity is cryptographically verified (no forgeable token)',
        category: 'security',
        status: authOk ? 'pass' : p.environment === 'production' ? 'fail' : 'warn',
        detail: authOk ? `AUTH_MODE=${p.authMode} (JWT verified)` : 'AUTH_MODE=mock — forgeable identity',
      });

      // Resilience — DR readiness derived from the latest measured game-day drill (G4).
      const posture = await this.deps.drService.posture(ctx, p.drTarget);
      const drStatus = posture.readiness.level === 'ready' ? 'pass' : posture.readiness.level === 'degraded' ? 'warn' : 'fail';
      criteria.push({
        key: 'dr-readiness',
        description: 'Disaster-recovery readiness measured from a recent drill',
        category: 'resilience',
        status: drStatus,
        detail: posture.latestDrill
          ? `level=${posture.readiness.level}; ${posture.readiness.reasons.join('; ') || 'RPO/RTO/regions met'}`
          : 'no DR drill on record — run a game-day failover',
      });

      // Observability — traces/metrics export configured (G4).
      criteria.push({
        key: 'observability',
        description: 'Traces + metrics export to a real backend',
        category: 'observability',
        status: p.observabilityConfigured ? 'pass' : 'warn',
        detail: p.observabilityConfigured
          ? 'OTLP export configured; /metrics served'
          : 'OTLP endpoint unset — /metrics still served, traces not exported',
      });

      // Delivery — a tested rollback path (a rollout that reached a terminal state).
      const rollouts = await this.deps.releaseService.list(ctx);
      const rolledBack = rollouts.some((r) => r.steps.some((s) => s.decision === 'rollback'));
      const anyTerminal = rollouts.some((r) => r.status !== 'in_progress');
      criteria.push({
        key: 'tested-rollback',
        description: 'Progressive delivery with a tested rollback path',
        category: 'delivery',
        status: rolledBack ? 'pass' : anyTerminal ? 'warn' : 'warn',
        detail: rolledBack
          ? 'a rollout exercised the automatic rollback path'
          : anyTerminal
            ? 'rollouts recorded but rollback not yet exercised'
            : 'no rollout recorded — run a canary to prove the rollback path',
      });

      // Data — the pilot tenant has been backfilled (G5).
      const provisioning = await this.deps.provisioningService.latest(ctx);
      criteria.push({
        key: 'pilot-backfill',
        description: 'Pilot tenant historical data backfilled',
        category: 'data',
        status: provisioning ? 'pass' : 'warn',
        detail: provisioning
          ? `backfilled ${provisioning.carriersCreated + provisioning.carriersReplayed} carriers / ${provisioning.loadsCreated + provisioning.loadsReplayed} loads (${provisioning.label})`
          : 'no backfill run recorded for this tenant',
      });

      // Product — an SLA target is contracted for the tenant.
      const sla = await this.deps.slaService.getTarget(ctx);
      criteria.push({
        key: 'sla-target',
        description: 'An enterprise SLA target is contracted',
        category: 'product',
        status: sla ? 'pass' : 'warn',
        detail: sla ? `tier=${sla.tier}, uptime≥${sla.uptimeObjective}` : 'no SLA target defined',
      });

      const result = assessLaunchReadiness(criteria);

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'launch.assessed',
          aggregateId: ctx.tenantId,
          aggregateType: 'launch_readiness',
          payload: { decision: result.decision, blockers: result.blockers.length, warnings: result.warnings.length },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'launch.assess',
        resourceType: 'launch_readiness',
        resourceId: ctx.tenantId,
        outcome: result.decision === 'no_go' ? 'failure' : 'success',
        reason: result.decision,
        metadata: { blockers: result.blockers, warnings: result.warnings, passed: result.passed, total: result.total },
      });
      return result;
    });
  }
}
