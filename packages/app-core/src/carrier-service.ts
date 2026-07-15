import type { MutableRepository, RequestContext } from '@relaygrid/contracts';
import {
  createCarrier,
  parseCarriersCsv,
  type Carrier,
  type NewCarrierInput,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface CarrierServiceDeps extends ServiceDeps {
  carriers: MutableRepository<Carrier>;
}

export interface CreateCarrierInput
  extends Omit<NewCarrierInput, 'id' | 'tenantId' | 'createdBy' | 'now'> {
  idempotencyKey: string;
}

/** Carrier database (spec §10.1–10.3 / plan Epic 1.2): manual entry + CSV import. */
export class CarrierService {
  constructor(private readonly deps: CarrierServiceDeps) {}

  async create(
    ctx: RequestContext,
    input: CreateCarrierInput,
  ): Promise<{ carrierId: string; replayed: boolean }> {
    return withSpan('CarrierService.create', async () => {
      authorize(ctx, 'carriers:edit', ctx.tenantId);
      const { value, replayed } = await this.deps.idempotency.remember(
        ctx.tenantId,
        input.idempotencyKey,
        async () => {
          const carrier = createCarrier({
            ...input,
            id: this.deps.ids.uuid(),
            tenantId: ctx.tenantId,
            createdBy: ctx.userId,
            now: this.deps.clock.now().toISOString(),
          });
          await this.deps.carriers.insert(ctx, carrier);
          await this.deps.events.publish(
            buildEnvelope(this.deps.ids, this.deps.clock, {
              ctx,
              type: 'carrier.created',
              aggregateId: carrier.id,
              aggregateType: 'carrier',
              payload: { legalName: carrier.legalName, mcNumber: carrier.mcNumber },
            }),
          );
          await audit(this.deps, ctx, {
            action: 'carrier.create',
            resourceType: 'carrier',
            resourceId: carrier.id,
            outcome: 'success',
          });
          return { carrierId: carrier.id };
        },
      );
      return { ...value, replayed };
    });
  }

  /** Bulk import (§10.1). Valid rows are inserted; invalid rows are reported. */
  async importCsv(
    ctx: RequestContext,
    csv: string,
  ): Promise<{ imported: number; errors: { row: number; issues: string[] }[] }> {
    authorize(ctx, 'carriers:edit', ctx.tenantId);
    const { carriers, errors } = parseCarriersCsv(csv, {
      tenantId: ctx.tenantId,
      createdBy: ctx.userId,
      now: this.deps.clock.now().toISOString(),
      nextId: () => this.deps.ids.uuid(),
    });
    for (const carrier of carriers) {
      await this.deps.carriers.insert(ctx, carrier);
    }
    if (carriers.length > 0) {
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'carrier.imported',
          aggregateId: ctx.tenantId,
          aggregateType: 'carrier',
          payload: { imported: carriers.length, failed: errors.length },
        }),
      );
    }
    await audit(this.deps, ctx, {
      action: 'carrier.import',
      resourceType: 'carrier',
      resourceId: null,
      outcome: errors.length === 0 ? 'success' : 'failure',
      metadata: { imported: carriers.length, failed: errors.length },
    });
    return { imported: carriers.length, errors };
  }

  async get(ctx: RequestContext, id: string): Promise<Carrier | null> {
    authorize(ctx, 'carriers:read', ctx.tenantId);
    return this.deps.carriers.findById(ctx, id);
  }

  async list(ctx: RequestContext): Promise<Carrier[]> {
    authorize(ctx, 'carriers:read', ctx.tenantId);
    return this.deps.carriers.list(ctx);
  }
}
