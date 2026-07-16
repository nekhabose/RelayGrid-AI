import type { MutableRepository, RequestContext } from '@relaygrid/contracts';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { CarrierService, CreateCarrierInput } from './carrier-service';
import type { CreateLoadInput, LoadService } from './load-service';

/**
 * A recorded pilot-tenant backfill run (Phase G5). A durable ledger row per run —
 * the evidence that a pilot tenant's historical carriers/loads were imported, which
 * the launch-readiness check reads to decide the `data` criterion.
 */
export interface PilotProvisioning {
  id: string;
  tenantId: string;
  version: number;
  label: string;
  carriersCreated: number;
  carriersReplayed: number;
  loadsCreated: number;
  loadsReplayed: number;
  completedAt: string;
}

export interface PilotDataset {
  /** A human label for the run (e.g. the pilot customer name / import file). */
  label: string;
  carriers?: CreateCarrierInput[];
  loads?: CreateLoadInput[];
}

export interface ProvisioningServiceDeps extends ServiceDeps {
  provisionings: MutableRepository<PilotProvisioning>;
  carrierService: CarrierService;
  loadService: LoadService;
}

/**
 * Pilot-tenant provisioning & historical backfill (Phase G5 — data migration
 * tooling). Imports a pilot customer's existing carriers and loads through the
 * **guarded** `CarrierService` / `LoadService` — validation, tenant isolation, and
 * idempotency are never bypassed, so re-running the same dataset is safe (every row
 * replays instead of double-creating). Each run is recorded to a durable ledger so
 * launch readiness can confirm the pilot data is in place before cutover.
 */
export class TenantProvisioningService {
  constructor(private readonly deps: ProvisioningServiceDeps) {}

  async backfill(ctx: RequestContext, dataset: PilotDataset): Promise<PilotProvisioning> {
    return withSpan('TenantProvisioningService.backfill', async () => {
      authorize(ctx, 'tenants:provision', ctx.tenantId);

      let carriersCreated = 0;
      let carriersReplayed = 0;
      for (const carrier of dataset.carriers ?? []) {
        const { replayed } = await this.deps.carrierService.create(ctx, carrier);
        if (replayed) carriersReplayed += 1;
        else carriersCreated += 1;
      }

      let loadsCreated = 0;
      let loadsReplayed = 0;
      for (const load of dataset.loads ?? []) {
        const { replayed } = await this.deps.loadService.create(ctx, load);
        if (replayed) loadsReplayed += 1;
        else loadsCreated += 1;
      }

      const record: PilotProvisioning = {
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        version: 1,
        label: dataset.label,
        carriersCreated,
        carriersReplayed,
        loadsCreated,
        loadsReplayed,
        completedAt: this.deps.clock.now().toISOString(),
      };
      await this.deps.provisionings.insert(ctx, record);

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'tenant.backfilled',
          aggregateId: record.id,
          aggregateType: 'pilot_provisioning',
          payload: { label: record.label, carriers: carriersCreated, loads: loadsCreated },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'tenant.backfill',
        resourceType: 'pilot_provisioning',
        resourceId: record.id,
        outcome: 'success',
        metadata: {
          label: record.label,
          carriersCreated,
          carriersReplayed,
          loadsCreated,
          loadsReplayed,
        },
      });
      return record;
    });
  }

  async list(ctx: RequestContext): Promise<PilotProvisioning[]> {
    authorize(ctx, 'tenants:provision', ctx.tenantId);
    const all = await this.deps.provisionings.list(ctx);
    return all.sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  }

  /** The most recent backfill run, or null before the first — read by launch readiness. */
  async latest(ctx: RequestContext): Promise<PilotProvisioning | null> {
    const all = await this.list(ctx);
    return all[0] ?? null;
  }
}
