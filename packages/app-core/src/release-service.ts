import { NotFoundError, type MutableRepository, type RequestContext } from '@relaygrid/contracts';
import {
  advanceRollout,
  currentTrafficSplit,
  startRollout,
  type HealthSample,
  type RolloutGate,
  type RolloutStage,
  type RolloutState,
  type RolloutStrategy,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface ReleaseServiceDeps extends ServiceDeps {
  rollouts: MutableRepository<RolloutState>;
}

export interface StartRolloutInput {
  strategy: RolloutStrategy;
  fromVersion: string;
  toVersion: string;
  gate?: Partial<RolloutGate>;
  stages?: RolloutStage[];
}

/**
 * Progressive delivery (Phase G5 — launch cutover). Records and drives a canary /
 * blue-green rollout: each observed health sample is fed to the pure
 * `advanceRollout` state machine, which promotes, holds, or **rolls back**
 * deterministically. The service owns durability + authorization + audit; the
 * promote/rollback decision is the domain's, so the tested rollback path is
 * reproducible from the numbers. In a live pipeline the samples come from the
 * canary fleet's `/metrics` scrape; here they arrive on the control endpoint so the
 * rollback path is provable without a monitoring stack.
 */
export class ReleaseService {
  constructor(private readonly deps: ReleaseServiceDeps) {}

  async start(ctx: RequestContext, input: StartRolloutInput): Promise<RolloutState> {
    return withSpan('ReleaseService.start', async () => {
      authorize(ctx, 'deploy:manage', ctx.tenantId);
      const rollout = startRollout({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        strategy: input.strategy,
        fromVersion: input.fromVersion,
        toVersion: input.toVersion,
        gate: input.gate,
        stages: input.stages,
        now: this.deps.clock.now().toISOString(),
      });
      await this.deps.rollouts.insert(ctx, rollout);
      await this.emit(ctx, rollout, 'deploy.rollout_started');
      await audit(this.deps, ctx, {
        action: 'deploy.rollout_start',
        resourceType: 'rollout',
        resourceId: rollout.id,
        outcome: 'success',
        metadata: { strategy: rollout.strategy, from: rollout.fromVersion, to: rollout.toVersion },
      });
      return rollout;
    });
  }

  /** Feed one observed health sample; the domain decides promote/hold/rollback. */
  async recordStep(ctx: RequestContext, id: string, sample: HealthSample): Promise<RolloutState> {
    return withSpan('ReleaseService.recordStep', async () => {
      authorize(ctx, 'deploy:manage', ctx.tenantId);
      const current = await this.deps.rollouts.findById(ctx, id);
      if (!current) throw new NotFoundError('rollout not found');
      const next = advanceRollout(current, sample, this.deps.clock.now().toISOString());
      await this.deps.rollouts.update(ctx, next, current.version);
      const step = next.steps[next.steps.length - 1]!;
      await this.emit(ctx, next, 'deploy.rollout_step');
      await audit(this.deps, ctx, {
        action: 'deploy.rollout_step',
        resourceType: 'rollout',
        resourceId: id,
        outcome: step.decision === 'rollback' ? 'failure' : 'success',
        reason: step.reasons.join('; '),
        metadata: { decision: step.decision, status: next.status, stage: step.stage },
      });
      return next;
    });
  }

  async get(ctx: RequestContext, id: string): Promise<RolloutState | null> {
    authorize(ctx, 'deploy:manage', ctx.tenantId);
    return this.deps.rollouts.findById(ctx, id);
  }

  async list(ctx: RequestContext): Promise<RolloutState[]> {
    authorize(ctx, 'deploy:manage', ctx.tenantId);
    const all = await this.deps.rollouts.list(ctx);
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private async emit(ctx: RequestContext, rollout: RolloutState, type: string): Promise<void> {
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type,
        aggregateId: rollout.id,
        aggregateType: 'rollout',
        payload: {
          status: rollout.status,
          stage: rollout.stages[rollout.currentStageIndex]?.name,
          split: currentTrafficSplit(rollout),
        },
      }),
    );
  }
}
