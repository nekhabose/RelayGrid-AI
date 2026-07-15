import { proxyActivities } from '@temporalio/workflow';
import type {
  Activities,
  AppointmentSchedulingInput,
  CoverLoadInput,
  RecoverLoadInput,
  TrackingExceptionInput,
} from './activities';

/**
 * Activity proxy with a retry policy. All external work goes through activities
 * so the workflow body stays deterministic and replayable (spec §27.2). If a
 * worker crashes mid-activity, Temporal re-drives the activity on recovery; the
 * activities are idempotent, so the workflow resumes to completion with its
 * invariants (notably book-exactly-once) intact.
 */
const {
  recordPingHandled,
  validateLoad,
  runCoverLoad,
  validateException,
  resolveException,
  submitAppointmentRequest,
  runRecoverLoad,
} = proxyActivities<Activities>({
  startToCloseTimeout: '2 minutes',
  retry: { maximumAttempts: 5, initialInterval: '1 second', backoffCoefficient: 2 },
});

/** The Phase 0 reference workflow — durable, retryable, restart-safe. */
export async function pingWorkflow(input: {
  pingId: string;
}): Promise<{ pingId: string; handledAt: string }> {
  return recordPingHandled({ pingId: input.pingId });
}

export interface CoverLoadResult {
  loadId: string;
  status: 'booked' | 'escalated' | 'no_coverage';
  bookingId: string | null;
}

/**
 * The cover-load workflow (spec §27.3 / plan Epic 1.11): the durable, retryable,
 * crash-safe orchestration tying Epics 1.5→1.10 together. It validates the load,
 * then delegates the real work to the `runCoverLoad` activity — which calls
 * `CoverLoadOrchestrator.cover` (match → outreach → negotiate → reserve → book).
 * Over-authority asks escalate to the §24.3 review queue inside the orchestrator,
 * so a human decides out of band via the approval UI (G3); the confirmed booking
 * auto-starts the tracking shipment via the `booking.confirmed` subscriber.
 *
 * Crash-safety: booking is keyed by a deterministic idempotency key and guarded
 * by the booking store's UNIQUE constraint, so if the worker dies after a
 * reservation but before the run records completion, Temporal re-runs the
 * activity and the load is still booked EXACTLY ONCE.
 */
export async function coverLoadWorkflow(input: CoverLoadInput): Promise<CoverLoadResult> {
  const validation = await validateLoad(input);
  if (!validation.ok) return { loadId: input.loadId, status: 'no_coverage', bookingId: null };

  const result = await runCoverLoad(input);
  return { loadId: input.loadId, status: result.status, bookingId: result.bookingId };
}

/** Tracking workflow handoff started at booking (spec §19.1 step 14, §20). */
export async function trackShipmentWorkflow(input: {
  bookingId: string;
  loadId: string;
}): Promise<{ bookingId: string; loadId: string }> {
  // The shipment aggregate is created by TrackingService on `booking.confirmed`;
  // this durable workflow is where long-running check-call scheduling lives.
  return { bookingId: input.bookingId, loadId: input.loadId };
}

export interface TrackingExceptionResult {
  caseId: string;
  status: 'resolved' | 'escalated' | 'ignored';
}

/**
 * The tracking-exception workflow (spec §27.3 / plan Phase 2): validate the raw
 * signal is a real, open exception, then resolve or escalate it. Automated
 * driver/dispatcher telephony contact is the G2 voice/SMS seam; until then an
 * open exception escalates to a human rather than being silently closed (§24.1).
 * Durable and retryable — `resolveException` is idempotent.
 */
export async function trackingExceptionWorkflow(
  input: TrackingExceptionInput,
): Promise<TrackingExceptionResult> {
  const validation = await validateException(input);
  if (!validation.valid) return { caseId: input.caseId, status: 'ignored' };

  // Telephony contact (contact driver → dispatcher) lands in G2; for now an
  // unresolved exception escalates to the human queue.
  const outcome = await resolveException({ ...input, resolved: false });
  return { caseId: input.caseId, status: outcome.status };
}

export interface AppointmentSchedulingResult {
  appointmentId: string;
  status: 'submitted' | 'not_found';
}

/**
 * The appointment-scheduling workflow (spec §21 / plan Phase 3 Epic 3.5): confirm
 * the appointment request exists and is ready for the facility interaction. The
 * facility-API / EDI / browser-automation attempt + human-review-on-uncertainty
 * decisioning is driven by AppointmentService (already invoked by the API);
 * the durable browser-automation worker (§21.4) lands with the G2 integrations.
 */
export async function appointmentSchedulingWorkflow(
  input: AppointmentSchedulingInput,
): Promise<AppointmentSchedulingResult> {
  const submission = await submitAppointmentRequest(input);
  return {
    appointmentId: input.appointmentId,
    status: submission.submitted ? 'submitted' : 'not_found',
  };
}

export interface RecoverLoadResult {
  loadId: string;
  status: 'rematching' | 'escalated';
  replacementCandidates: number;
}

/**
 * The carrier-falloff re-cover workflow (spec §27.3 / plan Phase 4): delegate to
 * `RecoveryService.recover` (mark falloff → release reservation → restart matching
 * → contact replacements → escalate if none). Durable and retryable; a load with
 * no replacement capacity escalates to a human rather than being left uncovered.
 */
export async function recoverLoadWorkflow(input: RecoverLoadInput): Promise<RecoverLoadResult> {
  const result = await runRecoverLoad(input);
  return {
    loadId: input.loadId,
    status: result.status,
    replacementCandidates: result.replacementCandidates,
  };
}
