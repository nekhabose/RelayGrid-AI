import {
  NotFoundError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  applyPreferenceConfirmation,
  createExplicitPreference,
  decidePreferenceConfirmation,
  inferPreference,
  type CarrierPreference,
  type PreferenceConfirmationDecision,
  type PreferenceLearningConfig,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface CarrierPreferenceServiceDeps extends ServiceDeps {
  preferences: MutableRepository<CarrierPreference>;
}

export interface RecordExplicitInput {
  carrierId: string;
  kind: string;
  value: string;
  idempotencyKey: string;
}

export interface ProposePreferenceInput {
  carrierId: string;
  kind: string;
  value: string;
  acceptedCount: number;
  rejectedCount: number;
  source?: 'inferred' | 'extracted';
  config?: Partial<PreferenceLearningConfig>;
}

const DEFAULT_CONFIG: PreferenceLearningConfig = {
  inferredLearningEnabled: true,
  confidenceThreshold: 0.7,
};

/**
 * Carrier preference learning (spec §10.5 / plan Phase 3 Epic 3.1). Explicit
 * preferences take effect immediately; inferred/extracted ones are proposed and
 * only take effect once `decidePreferenceConfirmation` clears them — auto when
 * confident, otherwise via a human confirmation. A tenant can disable inferred
 * learning entirely. Every change is versioned for the preference history.
 */
export class CarrierPreferenceService {
  constructor(private readonly deps: CarrierPreferenceServiceDeps) {}

  /** Record a user-entered preference — active immediately (§10.5). */
  async recordExplicit(
    ctx: RequestContext,
    input: RecordExplicitInput,
  ): Promise<{ preferenceId: string; replayed: boolean }> {
    return withSpan('CarrierPreferenceService.recordExplicit', async () => {
      authorize(ctx, 'carriers:edit', ctx.tenantId);
      const { value, replayed } = await this.deps.idempotency.remember(
        ctx.tenantId,
        input.idempotencyKey,
        async () => {
          const pref = createExplicitPreference({
            id: this.deps.ids.uuid(),
            tenantId: ctx.tenantId,
            carrierId: input.carrierId,
            kind: input.kind,
            value: input.value,
            createdBy: ctx.userId,
            now: this.deps.clock.now().toISOString(),
          });
          await this.deps.preferences.insert(ctx, pref);
          await this.emitRecorded(ctx, pref);
          await audit(this.deps, ctx, {
            action: 'preference.record',
            resourceType: 'carrier_preference',
            resourceId: pref.id,
            outcome: 'success',
            metadata: { carrierId: pref.carrierId, kind: pref.kind, source: pref.source },
          });
          return { preferenceId: pref.id };
        },
      );
      return { ...value, replayed };
    });
  }

  /**
   * Propose an inferred/extracted preference from accepted/rejected history
   * (§10.5). The decision governs the outcome: auto-applied (confirmed and
   * persisted), routed to a human (persisted as `proposed`), or discarded
   * (learning disabled — not persisted).
   */
  async propose(
    ctx: RequestContext,
    input: ProposePreferenceInput,
  ): Promise<{ preference: CarrierPreference | null; decision: PreferenceConfirmationDecision; reason: string }> {
    return withSpan('CarrierPreferenceService.propose', async () => {
      authorize(ctx, 'carriers:edit', ctx.tenantId);
      const config: PreferenceLearningConfig = { ...DEFAULT_CONFIG, ...input.config };
      const now = this.deps.clock.now().toISOString();
      const proposed = inferPreference({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        carrierId: input.carrierId,
        kind: input.kind,
        value: input.value,
        source: input.source,
        acceptedCount: input.acceptedCount,
        rejectedCount: input.rejectedCount,
        createdBy: ctx.userId,
        now,
      });
      const { decision, reason } = decidePreferenceConfirmation(config, proposed);

      if (decision === 'discard') {
        await audit(this.deps, ctx, {
          action: 'preference.infer',
          resourceType: 'carrier_preference',
          resourceId: proposed.id,
          outcome: 'failure',
          reason,
          metadata: { carrierId: proposed.carrierId, kind: proposed.kind, decision },
        });
        return { preference: null, decision, reason };
      }

      const stored = decision === 'auto_apply'
        ? applyPreferenceConfirmation(proposed, { approve: true, decidedBy: 'system', now })
        : proposed;
      await this.deps.preferences.insert(ctx, stored);
      await this.emitRecorded(ctx, stored);
      if (decision === 'auto_apply') await this.emitConfirmed(ctx, stored);
      await audit(this.deps, ctx, {
        action: 'preference.infer',
        resourceType: 'carrier_preference',
        resourceId: stored.id,
        outcome: 'success',
        metadata: { carrierId: stored.carrierId, kind: stored.kind, decision, confidence: stored.confidence },
      });
      return { preference: stored, decision, reason };
    });
  }

  /** Human confirmation/rejection of a proposed preference (§10.5). */
  async confirm(ctx: RequestContext, id: string, approve: boolean): Promise<CarrierPreference> {
    return withSpan('CarrierPreferenceService.confirm', async () => {
      authorize(ctx, 'carriers:edit', ctx.tenantId);
      const current = await this.requirePreference(ctx, id);
      // applyPreferenceConfirmation throws ConflictError (→409) if not proposed.
      const decided = applyPreferenceConfirmation(current, {
        approve,
        decidedBy: ctx.userId,
        now: this.deps.clock.now().toISOString(),
      });
      await this.deps.preferences.update(ctx, decided, current.version);
      await this.emitConfirmed(ctx, decided);
      await audit(this.deps, ctx, {
        action: 'preference.confirm',
        resourceType: 'carrier_preference',
        resourceId: decided.id,
        outcome: 'success',
        metadata: { status: decided.status },
      });
      return decided;
    });
  }

  async list(ctx: RequestContext, carrierId?: string): Promise<CarrierPreference[]> {
    authorize(ctx, 'carriers:read', ctx.tenantId);
    const all = await this.deps.preferences.list(ctx);
    return carrierId ? all.filter((p) => p.carrierId === carrierId) : all;
  }

  private async emitRecorded(ctx: RequestContext, pref: CarrierPreference): Promise<void> {
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'carrier_preference.recorded',
        aggregateId: pref.id,
        aggregateType: 'carrier_preference',
        payload: { carrierId: pref.carrierId, kind: pref.kind, source: pref.source, status: pref.status },
      }),
    );
  }

  private async emitConfirmed(ctx: RequestContext, pref: CarrierPreference): Promise<void> {
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'carrier_preference.confirmed',
        aggregateId: pref.id,
        aggregateType: 'carrier_preference',
        payload: { carrierId: pref.carrierId, kind: pref.kind, status: pref.status },
      }),
    );
  }

  private async requirePreference(ctx: RequestContext, id: string): Promise<CarrierPreference> {
    const pref = await this.deps.preferences.findById(ctx, id);
    if (!pref) throw new NotFoundError(`preference ${id} not found`);
    return pref;
  }
}
