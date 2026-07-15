import {
  NotFoundError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  applyAppointmentOutcome,
  applyReschedule,
  createAppointmentRequest,
  decideAppointmentOutcome,
  requestReschedule,
  type Appointment,
  type AppointmentAttempt,
  type AppointmentOutcomeDecision,
  type AppointmentPolicyConfig,
  type NewAppointmentInput,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { ReviewService } from './review-service';

export interface AppointmentServiceDeps extends ServiceDeps {
  appointments: MutableRepository<Appointment>;
  reviews: ReviewService;
}

export interface RequestAppointmentInput
  extends Omit<NewAppointmentInput, 'id' | 'tenantId' | 'createdBy' | 'now'> {
  idempotencyKey: string;
}

export interface SubmitAttemptInput {
  attempt: AppointmentAttempt;
  details?: { confirmedStart?: string; confirmedEnd?: string; confirmationNumber?: string | null; dock?: string | null };
  config?: Partial<AppointmentPolicyConfig>;
}

const DEFAULT_CONFIG: AppointmentPolicyConfig = { automationConfidenceThreshold: 0.75 };

/**
 * Appointment scheduling (spec §21 / plan Phase 3 Epic 3.5). Requests move
 * through the §21.3 status machine; a scheduling attempt is resolved by the
 * deterministic `decideAppointmentOutcome`. An uncertain browser-automation
 * result (§21.4) never self-confirms — it routes to a human review instead
 * (§24.1, §26.8). The Playwright worker + credential vault that drives portals
 * is a seam wired at the composition root (deferred).
 */
export class AppointmentService {
  constructor(private readonly deps: AppointmentServiceDeps) {}

  async request(
    ctx: RequestContext,
    input: RequestAppointmentInput,
  ): Promise<{ appointmentId: string; replayed: boolean }> {
    return withSpan('AppointmentService.request', async () => {
      authorize(ctx, 'appointments:manage', ctx.tenantId);
      const { value, replayed } = await this.deps.idempotency.remember(
        ctx.tenantId,
        input.idempotencyKey,
        async () => {
          const appt = createAppointmentRequest({
            ...input,
            id: this.deps.ids.uuid(),
            tenantId: ctx.tenantId,
            createdBy: ctx.userId,
            now: this.deps.clock.now().toISOString(),
          });
          await this.deps.appointments.insert(ctx, appt);
          await this.deps.events.publish(
            buildEnvelope(this.deps.ids, this.deps.clock, {
              ctx,
              type: 'appointment.requested',
              aggregateId: appt.id,
              aggregateType: 'appointment',
              payload: { loadId: appt.loadId, stop: appt.stop, channel: appt.schedulingChannel },
            }),
          );
          await audit(this.deps, ctx, {
            action: 'appointment.schedule',
            resourceType: 'appointment',
            resourceId: appt.id,
            outcome: 'success',
            metadata: { loadId: appt.loadId, channel: appt.schedulingChannel },
          });
          return { appointmentId: appt.id };
        },
      );
      return { ...value, replayed };
    });
  }

  /** Resolve a scheduling attempt (§21.3/§21.4) — uncertain results go to review. */
  async submitAttempt(
    ctx: RequestContext,
    id: string,
    input: SubmitAttemptInput,
  ): Promise<{ appointment: Appointment; decision: AppointmentOutcomeDecision; reviewId?: string }> {
    return withSpan('AppointmentService.submitAttempt', async () => {
      authorize(ctx, 'appointments:manage', ctx.tenantId);
      const current = await this.requireAppointment(ctx, id);
      const config: AppointmentPolicyConfig = { ...DEFAULT_CONFIG, ...input.config };
      const decision = decideAppointmentOutcome(config, input.attempt);
      const updated = applyAppointmentOutcome(current, decision, input.details ?? {});
      await this.deps.appointments.update(ctx, updated, current.version);

      let reviewId: string | undefined;
      if (decision.outcome === 'requires_human_review') {
        const review = await this.deps.reviews.raise(ctx, {
          kind: 'autonomous_override',
          loadId: current.loadId,
          triggers: ['low_confidence'],
          context: { appointmentId: current.id, channel: current.schedulingChannel, reason: decision.reason },
        });
        reviewId = review.id;
        await this.deps.events.publish(
          buildEnvelope(this.deps.ids, this.deps.clock, {
            ctx,
            type: 'appointment.review_requested',
            aggregateId: current.id,
            aggregateType: 'appointment',
            payload: { loadId: current.loadId, reviewId, reason: decision.reason },
          }),
        );
      } else if (decision.outcome === 'confirmed') {
        await this.deps.events.publish(
          buildEnvelope(this.deps.ids, this.deps.clock, {
            ctx,
            type: 'appointment.confirmed',
            aggregateId: current.id,
            aggregateType: 'appointment',
            payload: { loadId: current.loadId, confirmationNumber: updated.confirmationNumber },
          }),
        );
      }
      await audit(this.deps, ctx, {
        action: 'appointment.schedule',
        resourceType: 'appointment',
        resourceId: current.id,
        outcome: decision.outcome === 'failed' ? 'failure' : 'success',
        reason: decision.reason,
        metadata: { outcome: decision.outcome, reviewId },
      });
      return { appointment: updated, decision, reviewId };
    });
  }

  async requestReschedule(ctx: RequestContext, id: string): Promise<Appointment> {
    authorize(ctx, 'appointments:manage', ctx.tenantId);
    const current = await this.requireAppointment(ctx, id);
    const updated = requestReschedule(current);
    return this.deps.appointments.update(ctx, updated, current.version);
  }

  async reschedule(
    ctx: RequestContext,
    id: string,
    window: { requestedStart: string; requestedEnd: string },
  ): Promise<Appointment> {
    authorize(ctx, 'appointments:manage', ctx.tenantId);
    const current = await this.requireAppointment(ctx, id);
    const updated = applyReschedule(current, window);
    const saved = await this.deps.appointments.update(ctx, updated, current.version);
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'appointment.rescheduled',
        aggregateId: saved.id,
        aggregateType: 'appointment',
        payload: { loadId: saved.loadId, requestedStart: saved.requestedStart },
      }),
    );
    return saved;
  }

  async get(ctx: RequestContext, id: string): Promise<Appointment | null> {
    authorize(ctx, 'appointments:manage', ctx.tenantId);
    return this.deps.appointments.findById(ctx, id);
  }

  async list(ctx: RequestContext, loadId?: string): Promise<Appointment[]> {
    authorize(ctx, 'appointments:manage', ctx.tenantId);
    const all = await this.deps.appointments.list(ctx);
    return loadId ? all.filter((a) => a.loadId === loadId) : all;
  }

  private async requireAppointment(ctx: RequestContext, id: string): Promise<Appointment> {
    const appt = await this.deps.appointments.findById(ctx, id);
    if (!appt) throw new NotFoundError(`appointment ${id} not found`);
    return appt;
  }
}
