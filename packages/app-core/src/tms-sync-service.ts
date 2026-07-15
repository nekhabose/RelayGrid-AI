import {
  NotFoundError,
  type MutableRepository,
  type Repository,
  type RequestContext,
  type TenantOwned,
} from '@relaygrid/contracts';
import {
  mapTmsLoad,
  reconcileTmsLoad,
  type Integration,
  type Load,
  type RevisableLoadFields,
  type TmsLoadPayload,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { audit, type ServiceDeps } from './service-context';
import { assertEnabled, type IntegrationService } from './integration-service';
import type { LoadService } from './load-service';
import type { ReviewService } from './review-service';

/** Maps a provider's external load id to the mirrored internal load (§45.6). */
export interface TmsLink extends TenantOwned {
  id: string;
  tenantId: string;
  integrationId: string;
  externalId: string;
  loadId: string;
  updatedAt: string;
}

export interface TmsSyncServiceDeps extends ServiceDeps {
  loadService: LoadService;
  loads: Repository<Load>;
  links: Repository<TmsLink>;
  integrations: MutableRepository<Integration>;
  integrationService: IntegrationService;
  reviewService: ReviewService;
}

export interface SyncTmsLoadInput {
  integrationId: string;
  payload: TmsLoadPayload;
  /** Idempotency/replay key for a webhook delivery. */
  deliveryId?: string;
}

export type TmsSyncAction = 'created' | 'updated' | 'flagged' | 'unchanged';

export interface TmsSyncResult {
  action: TmsSyncAction;
  loadId: string;
  externalId: string;
  driftFields: string[];
  replayed: boolean;
}

/**
 * TMS bidirectional sync (spec §25, §45.6 / plan Phase 2). A TMS load arrives via
 * webhook or poll, is normalized through the connector's mapping config, and is
 * either created as a new internal load or reconciled against the existing mirror.
 * The TMS is the source of truth for uncommitted loads (drift is applied); once a
 * load is reserved/booked, a divergence is FLAGGED to a human, never applied
 * silently underneath a carrier. Every sync is written to the integration event
 * log and is idempotent per delivery.
 */
export class TmsSyncService {
  constructor(private readonly deps: TmsSyncServiceDeps) {}

  async syncLoad(ctx: RequestContext, input: SyncTmsLoadInput): Promise<TmsSyncResult> {
    return withSpan('TmsSyncService.syncLoad', async () => {
      // Idempotency dedupes a redelivered webhook (same deliveryId). Without a
      // delivery id (e.g. a poll cycle) each call is a fresh reconciliation — it
      // must NOT be keyed on externalId, or drift could never be applied.
      if (!input.deliveryId) {
        return { ...(await this.runSync(ctx, input)), replayed: false };
      }
      const { value, replayed } = await this.deps.idempotency.remember(ctx.tenantId, input.deliveryId, () =>
        this.runSync(ctx, input),
      );
      return { ...value, replayed };
    });
  }

  private async runSync(ctx: RequestContext, input: SyncTmsLoadInput): Promise<Omit<TmsSyncResult, 'replayed'>> {
    const integration = assertEnabled(
      await this.deps.integrations.findById(ctx, input.integrationId),
      input.integrationId,
    );
    const requestId = input.deliveryId ?? `${input.integrationId}:${input.payload.externalId}:${this.deps.ids.uuid()}`;

    try {
      const normalized = mapTmsLoad(input.payload, integration.mappingConfig);
      const linkId = `${input.integrationId}:${normalized.externalId}`;
      const existing = await this.deps.links.findById(ctx, linkId);

      let result: Omit<TmsSyncResult, 'replayed'>;
      if (!existing) {
        result = await this.createFromTms(ctx, integration, normalized, linkId);
      } else {
        result = await this.reconcileExisting(ctx, existing, normalized);
      }

      await this.deps.integrationService.recordCall(ctx, {
        integrationId: input.integrationId,
        operation: 'tms.load.sync',
        requestId,
        status: 'success',
        requestMeta: { externalId: normalized.externalId, action: result.action },
      });
      return result;
    } catch (err) {
      await this.deps.integrationService.recordCall(ctx, {
        integrationId: input.integrationId,
        operation: 'tms.load.sync',
        requestId,
        status: 'dead_lettered',
        errorCategory: 'validation',
        requestMeta: { externalId: input.payload.externalId },
        responseMeta: { error: err instanceof Error ? err.message : 'sync failed' },
      });
      throw err;
    }
  }

  private async createFromTms(
    ctx: RequestContext,
    integration: Integration,
    normalized: ReturnType<typeof mapTmsLoad>,
    linkId: string,
  ): Promise<Omit<TmsSyncResult, 'replayed'>> {
    const created = await this.deps.loadService.create(ctx, {
      reference: normalized.reference,
      source: 'tms',
      equipment: normalized.equipment,
      commodity: normalized.commodity,
      weightLbs: normalized.weightLbs,
      hazmat: normalized.hazmat,
      teamRequired: normalized.teamRequired,
      pickup: normalized.pickup,
      delivery: normalized.delivery,
      distanceMiles: normalized.distanceMiles,
      targetRate: normalized.targetRate,
      maxRate: normalized.maxRate,
      idempotencyKey: `tms-create-${linkId}`,
    });
    await this.deps.links.insert(ctx, {
      id: linkId,
      tenantId: ctx.tenantId,
      integrationId: integration.id,
      externalId: normalized.externalId,
      loadId: created.loadId,
      updatedAt: this.deps.clock.now().toISOString(),
    });
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'tms.load_synced',
        aggregateId: created.loadId,
        aggregateType: 'load',
        payload: { externalId: normalized.externalId, provider: integration.provider },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'tms.sync',
      resourceType: 'load',
      resourceId: created.loadId,
      outcome: 'success',
      metadata: { externalId: normalized.externalId, action: 'created' },
    });
    return { action: 'created', loadId: created.loadId, externalId: normalized.externalId, driftFields: [] };
  }

  private async reconcileExisting(
    ctx: RequestContext,
    link: TmsLink,
    normalized: ReturnType<typeof mapTmsLoad>,
  ): Promise<Omit<TmsSyncResult, 'replayed'>> {
    const load = await this.deps.loads.findById(ctx, link.loadId);
    if (!load) throw new NotFoundError(`mirrored load ${link.loadId} not found`);

    const rec = reconcileTmsLoad(load, normalized);
    const driftFields = rec.drift.map((d) => d.field);

    if (rec.inSync) {
      return { action: 'unchanged', loadId: load.id, externalId: normalized.externalId, driftFields: [] };
    }

    if (rec.recommendation === 'update_internal') {
      const { patch, hasNonRevisable } = this.splitDrift(load, normalized, driftFields);
      if (Object.keys(patch).length > 0) {
        await this.deps.loadService.revise(ctx, load.id, patch, 'tms_reconcile');
      }
      await this.emitReconciled(ctx, load.id, normalized.externalId, driftFields, 'update_internal');
      if (hasNonRevisable) {
        await this.raiseReconcileReview(ctx, load.id, normalized.externalId, driftFields);
        return { action: 'flagged', loadId: load.id, externalId: normalized.externalId, driftFields };
      }
      return { action: 'updated', loadId: load.id, externalId: normalized.externalId, driftFields };
    }

    // flag_conflict: committed load diverges from TMS — a human must decide.
    await this.raiseReconcileReview(ctx, load.id, normalized.externalId, driftFields);
    await this.emitReconciled(ctx, load.id, normalized.externalId, driftFields, 'flag_conflict');
    return { action: 'flagged', loadId: load.id, externalId: normalized.externalId, driftFields };
  }

  /** Partition drift into fields we may revise vs stop/structural fields that need review. */
  private splitDrift(
    load: Load,
    normalized: ReturnType<typeof mapTmsLoad>,
    driftFields: string[],
  ): { patch: RevisableLoadFields; hasNonRevisable: boolean } {
    const patch: RevisableLoadFields = {};
    let hasNonRevisable = false;
    for (const field of driftFields) {
      switch (field) {
        case 'commodity':
          patch.commodity = normalized.commodity;
          break;
        case 'weightLbs':
          patch.weightLbs = normalized.weightLbs;
          break;
        case 'hazmat':
          patch.hazmat = normalized.hazmat;
          break;
        case 'teamRequired':
          patch.teamRequired = normalized.teamRequired;
          break;
        case 'targetRate':
          patch.targetRate = normalized.targetRate;
          break;
        case 'maxRate':
          patch.maxRate = normalized.maxRate;
          break;
        default:
          // reference / stop windows are structural — not applied autonomously.
          hasNonRevisable = true;
      }
    }
    return { patch, hasNonRevisable };
  }

  private async emitReconciled(
    ctx: RequestContext,
    loadId: string,
    externalId: string,
    driftFields: string[],
    recommendation: string,
  ): Promise<void> {
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'tms.load_reconciled',
        aggregateId: loadId,
        aggregateType: 'load',
        payload: { externalId, driftFields, recommendation },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'tms.reconcile',
      resourceType: 'load',
      resourceId: loadId,
      outcome: 'success',
      metadata: { externalId, driftFields, recommendation },
    });
  }

  private async raiseReconcileReview(
    ctx: RequestContext,
    loadId: string,
    externalId: string,
    driftFields: string[],
  ): Promise<void> {
    await this.deps.reviewService.raise(ctx, {
      kind: 'autonomous_override',
      loadId,
      triggers: ['conflicting_records'],
      context: { source: 'tms_reconcile', externalId, driftFields },
    });
  }

  async linkForExternalId(ctx: RequestContext, integrationId: string, externalId: string): Promise<TmsLink | null> {
    return this.deps.links.findById(ctx, `${integrationId}:${externalId}`);
  }
}
