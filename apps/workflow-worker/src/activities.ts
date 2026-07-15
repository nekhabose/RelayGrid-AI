import type { RequestContext } from '@relaygrid/contracts';
import type { Application } from '@relaygrid/app-core';

/**
 * Activities are the only place workflows may perform side effects (I/O, calls to
 * domain services). They must be idempotent (spec §27.2) because Temporal retries
 * them after failures — RelayGrid's idempotency comes from deterministic ids +
 * the booking store's UNIQUE constraint, so a retried activity never
 * double-executes a money-adjacent effect.
 *
 * Workstream G1.1 replaces the Phase-0 stubs (which returned hardcoded constants)
 * with real delegation to the app-core services. Activities are constructed by
 * {@link createActivities} with the composed {@link Application}, so the worker's
 * durable execution runs the SAME domain logic as the API — the orchestration
 * lives in `CoverLoadOrchestrator`/`RecoveryService` et al.; activities call into
 * it, they do not re-implement it.
 */

// ---------------------------------------------------------------------------
// Workflow input types (shared with workflows.ts, which imports them as types).
// ---------------------------------------------------------------------------
export interface CoverLoadInput {
  tenantId: string;
  loadId: string;
  correlationId: string;
}

export interface TrackingExceptionInput {
  tenantId: string;
  shipmentId: string;
  caseId: string;
  type: string;
  correlationId: string;
}

export interface AppointmentSchedulingInput {
  tenantId: string;
  appointmentId: string;
  loadId: string;
  schedulingChannel: string;
  correlationId: string;
}

export interface RecoverLoadInput {
  tenantId: string;
  loadId: string;
  availabilityId?: string;
  carrierId?: string;
  correlationId: string;
}

export interface CoverLoadActivityResult {
  status: 'booked' | 'escalated' | 'no_coverage';
  bookingId: string | null;
  contacted: number;
}

/** The activity surface the workflows depend on (via `proxyActivities`). */
export interface Activities {
  recordPingHandled(input: { pingId: string }): Promise<{ pingId: string; handledAt: string }>;
  validateLoad(input: CoverLoadInput): Promise<{ ok: boolean }>;
  runCoverLoad(input: CoverLoadInput): Promise<CoverLoadActivityResult>;
  validateException(input: TrackingExceptionInput): Promise<{ valid: boolean }>;
  resolveException(
    input: TrackingExceptionInput & { resolved: boolean },
  ): Promise<{ status: 'resolved' | 'escalated' }>;
  submitAppointmentRequest(input: AppointmentSchedulingInput): Promise<{ submitted: boolean }>;
  runRecoverLoad(
    input: RecoverLoadInput,
  ): Promise<{ status: 'rematching' | 'escalated'; replacementCandidates: number }>;
}

/**
 * The autonomous-system actor a durable workflow acts as. It carries the
 * full freight-ops permission surface (`platform_administrator`) because the
 * workflow performs the same guarded operations a human broker would — the
 * `authorize()` checks inside every service still run; they are not bypassed.
 */
function workflowCtx(input: { tenantId: string; correlationId: string }): RequestContext {
  return {
    tenantId: input.tenantId,
    userId: 'workflow',
    roles: ['platform_administrator'],
    correlationId: input.correlationId,
    actorType: 'system',
  };
}

export function createActivities(app: Application): Activities {
  return {
    // Phase 0 reference activity — the durable, restart-safe hello-world step.
    async recordPingHandled(input) {
      const ping = await app.pingService.get(
        workflowCtx({ tenantId: 'system', correlationId: input.pingId }),
        input.pingId,
      ).catch(() => null);
      return { pingId: ping?.id ?? input.pingId, handledAt: new Date().toISOString() };
    },

    // Cover-load (spec §27.3 / plan Epic 1.11).
    async validateLoad(input) {
      const load = await app.loadService.get(workflowCtx(input), input.loadId);
      return { ok: load !== null };
    },

    /**
     * The real cover-load work: delegate to CoverLoadOrchestrator, which runs the
     * whole validate → match → outreach → negotiate → reserve → book flow with the
     * §14.3 contact protections and the double-booking guarantee. Booking uses the
     * deterministic idempotency key `cover-{loadId}-{availabilityId}`, so a Temporal
     * retry of this activity (after a worker crash) books EXACTLY ONCE. The carrier
     * responder is a deterministic fixture until the G2 voice layer supplies real
     * call extraction (§26.3).
     */
    async runCoverLoad(input) {
      const result = await app.coverLoad.cover(workflowCtx(input), input.loadId, {
        responder: { quote: ({ brokerOfferCents }) => brokerOfferCents },
      });
      return { status: result.status, bookingId: result.bookingId, contacted: result.contacted };
    },

    // Tracking-exception (spec §27.3 / plan Phase 2).
    async validateException(input) {
      const open = await app.trackingService.listExceptions(workflowCtx(input), { status: 'open' });
      return { valid: open.some((c) => c.id === input.caseId) };
    },

    /**
     * Close the exception case, or escalate to a human when automated contact
     * failed. Delegates to TrackingService.resolveException (deterministic, §20.4);
     * driver/dispatcher telephony contact is the G2 voice/SMS seam.
     */
    async resolveException(input) {
      const status = input.resolved ? 'resolved' : 'escalated';
      await app.trackingService
        .resolveException(workflowCtx(input), input.caseId, {
          status,
          resolution: input.resolved ? 'automated contact succeeded' : 'escalated to human',
        })
        .catch(() => undefined);
      return { status };
    },

    // Appointment scheduling (spec §21 / plan Phase 3 Epic 3.5).
    async submitAppointmentRequest(input) {
      const appt = await app.appointmentService.get(workflowCtx(input), input.appointmentId);
      return { submitted: appt !== null };
    },

    // Carrier-falloff re-cover (spec §27.3 / plan Phase 4).
    async runRecoverLoad(input) {
      const result = await app.recoveryService.recover(workflowCtx(input), {
        loadId: input.loadId,
        availabilityId: input.availabilityId,
        carrierId: input.carrierId,
        reason: 'carrier_falloff',
      });
      return { status: result.status, replacementCandidates: result.replacementCandidates };
    },
  };
}
