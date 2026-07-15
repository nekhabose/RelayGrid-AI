import {
  NotFoundError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  assessDriverAssignment,
  assignEquipment,
  createDriver,
  recordDriverCheckIn,
  type Driver,
  type GeoPoint,
  type NewDriverInput,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { ReviewService } from './review-service';

export interface DriverServiceDeps extends ServiceDeps {
  drivers: MutableRepository<Driver>;
  reviews: ReviewService;
}

export interface CreateDriverInput
  extends Omit<NewDriverInput, 'id' | 'tenantId' | 'createdBy' | 'now'> {
  idempotencyKey: string;
}

export interface AssignDriverInput {
  driverId: string;
  /** The carrier the booking/load belongs to (assignment must match). */
  carrierId: string;
  /** The covered load, so an ineligible assignment can raise a review. */
  loadId: string;
  truckId?: string | null;
  trailerId?: string | null;
  tripHoursEstimate?: number;
  deliveryMs?: number;
}

export interface AssignDriverResult {
  driver: Driver;
  assigned: boolean;
  issues: string[];
  reviewId?: string;
}

/**
 * Driver management (spec §10.4 / plan Phase 3 Epic 3.1 & 3.4). Owns the driver
 * aggregate and the driver-assignment gate: assignment is only performed
 * autonomously when `assessDriverAssignment` clears every safety check
 * (carrier match, tracking consent, verified license, HOS, home-time). An
 * ineligible assignment is NEVER forced — it raises a human review instead
 * (§24.1). The model never overrides these gates (§26.7).
 */
export class DriverService {
  constructor(private readonly deps: DriverServiceDeps) {}

  async create(
    ctx: RequestContext,
    input: CreateDriverInput,
  ): Promise<{ driverId: string; replayed: boolean }> {
    return withSpan('DriverService.create', async () => {
      authorize(ctx, 'drivers:manage', ctx.tenantId);
      const { value, replayed } = await this.deps.idempotency.remember(
        ctx.tenantId,
        input.idempotencyKey,
        async () => {
          const driver = createDriver({
            ...input,
            id: this.deps.ids.uuid(),
            tenantId: ctx.tenantId,
            createdBy: ctx.userId,
            now: this.deps.clock.now().toISOString(),
          });
          await this.deps.drivers.insert(ctx, driver);
          await this.deps.events.publish(
            buildEnvelope(this.deps.ids, this.deps.clock, {
              ctx,
              type: 'driver.created',
              aggregateId: driver.id,
              aggregateType: 'driver',
              payload: { carrierId: driver.carrierId, name: driver.name },
            }),
          );
          await audit(this.deps, ctx, {
            action: 'driver.create',
            resourceType: 'driver',
            resourceId: driver.id,
            outcome: 'success',
          });
          return { driverId: driver.id };
        },
      );
      return { ...value, replayed };
    });
  }

  /** Assign a driver (and equipment) to a covered load — gated by §10.4 checks. */
  async assign(ctx: RequestContext, input: AssignDriverInput): Promise<AssignDriverResult> {
    return withSpan('DriverService.assign', async () => {
      authorize(ctx, 'drivers:manage', ctx.tenantId);
      const driver = await this.requireDriver(ctx, input.driverId);
      const assessment = assessDriverAssignment(driver, {
        carrierId: input.carrierId,
        tripHoursEstimate: input.tripHoursEstimate,
        deliveryMs: input.deliveryMs,
      });

      if (!assessment.eligible) {
        // Route the ineligible assignment to a human rather than forcing it.
        const review = await this.deps.reviews.raise(ctx, {
          kind: 'autonomous_override',
          loadId: input.loadId,
          triggers: ['verification_failed'],
          context: { driverId: driver.id, carrierId: input.carrierId, issues: assessment.issues },
        });
        await audit(this.deps, ctx, {
          action: 'driver.assign',
          resourceType: 'driver',
          resourceId: driver.id,
          outcome: 'denied',
          reason: assessment.issues.join('; '),
          metadata: { loadId: input.loadId, reviewId: review.id },
        });
        return { driver, assigned: false, issues: assessment.issues, reviewId: review.id };
      }

      const assigned = assignEquipment(driver, {
        truckId: input.truckId,
        trailerId: input.trailerId,
      });
      const saved = await this.deps.drivers.update(ctx, assigned, driver.version);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'driver.assigned',
          aggregateId: saved.id,
          aggregateType: 'driver',
          payload: { loadId: input.loadId, carrierId: input.carrierId, truckId: saved.assignedTruckId },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'driver.assign',
        resourceType: 'driver',
        resourceId: saved.id,
        outcome: 'success',
        metadata: { loadId: input.loadId },
      });
      return { driver: saved, assigned: true, issues: [] };
    });
  }

  /** Record a driver check-in (live location + HOS, §10.4). */
  async checkIn(
    ctx: RequestContext,
    id: string,
    update: { location?: GeoPoint; hoursOfServiceRemaining?: number; availableFrom?: string },
  ): Promise<Driver> {
    authorize(ctx, 'drivers:manage', ctx.tenantId);
    const driver = await this.requireDriver(ctx, id);
    const updated = recordDriverCheckIn(driver, update);
    return this.deps.drivers.update(ctx, updated, driver.version);
  }

  async get(ctx: RequestContext, id: string): Promise<Driver | null> {
    authorize(ctx, 'carriers:read', ctx.tenantId);
    return this.deps.drivers.findById(ctx, id);
  }

  async list(ctx: RequestContext, carrierId?: string): Promise<Driver[]> {
    authorize(ctx, 'carriers:read', ctx.tenantId);
    const all = await this.deps.drivers.list(ctx);
    return carrierId ? all.filter((d) => d.carrierId === carrierId) : all;
  }

  private async requireDriver(ctx: RequestContext, id: string): Promise<Driver> {
    const driver = await this.deps.drivers.findById(ctx, id);
    if (!driver) throw new NotFoundError(`driver ${id} not found`);
    return driver;
  }
}
