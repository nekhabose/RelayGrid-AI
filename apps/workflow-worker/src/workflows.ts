import { proxyActivities, defineSignal, setHandler, condition } from '@temporalio/workflow';
import type * as activities from './activities';
import type {
  AppointmentSchedulingInput,
  CoverLoadInput,
  RecoverLoadInput,
  TrackingExceptionInput,
} from './activities';

/**
 * Activity proxy with a retry policy. All external work goes through activities
 * so the workflow itself stays deterministic and replayable (spec §27.2).
 */
const {
  recordPingHandled,
  validateLoad,
  generateCandidates,
  runOutreachAndNegotiate,
  reserveAndBook,
  startTracking,
  validateException,
  contactDriver,
  contactDispatcher,
  updateEta,
  notifyBroker,
  rescheduleAppointment,
  closeOrEscalateCase,
  submitAppointmentRequest,
  attemptScheduling,
  raiseAppointmentReview,
  markFalloff,
  releaseFalloffReservation,
  notifyBrokerFalloff,
  recalcPickupFeasibility,
  restartMatching,
  contactReplacements,
  updateShipper,
} = proxyActivities<typeof activities>({
  startToCloseTimeout: '30 seconds',
  retry: { maximumAttempts: 5, initialInterval: '1 second', backoffCoefficient: 2 },
});

/** The Phase 0 reference workflow — durable, retryable, restart-safe. */
export async function pingWorkflow(input: {
  pingId: string;
}): Promise<{ pingId: string; handledAt: string }> {
  return recordPingHandled({ pingId: input.pingId });
}

/** Human approval signal for the approval queue (spec §24.3). */
export const approveSignal = defineSignal<[{ approvedRateCents: number }]>('approve');
export const rejectSignal = defineSignal('reject');

export interface CoverLoadResult {
  loadId: string;
  status: 'booked' | 'escalated' | 'no_coverage';
  bookingId: string | null;
}

/**
 * The cover-load workflow (spec §27.3 / plan Epic 1.11): the durable, retryable,
 * cancellable, human-signal-aware orchestration tying Epics 1.5→1.10 together.
 * Each step is an idempotent activity; a human approval arrives as a signal so
 * the workflow can pause for a rate decision without holding a thread.
 */
export async function coverLoadWorkflow(input: CoverLoadInput): Promise<CoverLoadResult> {
  const validation = await validateLoad(input);
  if (!validation.ok) return { loadId: input.loadId, status: 'no_coverage', bookingId: null };

  await generateCandidates(input);

  // Human approval state lives in an object so signal handlers can mutate it
  // across `await condition(...)` boundaries (spec §24.3 approval queue).
  const review: { approvedRateCents: number | null; rejected: boolean } = {
    approvedRateCents: null,
    rejected: false,
  };
  setHandler(approveSignal, (payload) => {
    review.approvedRateCents = payload.approvedRateCents;
  });
  setHandler(rejectSignal, () => {
    review.rejected = true;
  });

  const negotiation = await runOutreachAndNegotiate(input);
  const availabilityId = negotiation.availabilityId;
  if (availabilityId === null) {
    return { loadId: input.loadId, status: 'escalated', bookingId: null };
  }

  let finalRateCents = negotiation.agreedRateCents;
  if (finalRateCents === null) {
    // Escalated: wait up to an hour for an approval/rejection signal.
    await condition(() => review.approvedRateCents !== null || review.rejected, '1 hour');
    if (review.rejected || review.approvedRateCents === null) {
      return { loadId: input.loadId, status: 'escalated', bookingId: null };
    }
    finalRateCents = review.approvedRateCents;
  }

  const booking = await reserveAndBook({ ...input, availabilityId, agreedRateCents: finalRateCents });
  if (!booking.bookingId) return { loadId: input.loadId, status: 'no_coverage', bookingId: null };

  await startTracking({ ...input, bookingId: booking.bookingId });
  return { loadId: input.loadId, status: 'booked', bookingId: booking.bookingId };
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
 * The tracking-exception workflow (spec §27.3 / plan Phase 2): detect → validate →
 * contact driver → contact dispatcher → update ETA → notify broker → reschedule →
 * close or escalate. Durable and retryable: each contact attempt is an idempotent
 * activity, and a case that automated outreach cannot resolve escalates to a human
 * rather than being silently closed.
 */
export async function trackingExceptionWorkflow(
  input: TrackingExceptionInput,
): Promise<TrackingExceptionResult> {
  const validation = await validateException(input);
  if (!validation.valid) return { caseId: input.caseId, status: 'ignored' };

  // Try the driver first, then the dispatcher; capture any fresh ETA.
  const driver = await contactDriver(input);
  const dispatcher = driver.reached ? { reached: true, newEta: driver.newEta } : await contactDispatcher(input);
  const newEta = driver.newEta ?? dispatcher.newEta;
  if (newEta) {
    await updateEta({ ...input, newEta });
    await rescheduleAppointment(input);
  }

  await notifyBroker(input);

  const resolved = driver.reached || dispatcher.reached;
  const outcome = await closeOrEscalateCase({ ...input, resolved });
  return { caseId: input.caseId, status: outcome.status };
}

export interface AppointmentSchedulingResult {
  appointmentId: string;
  status: 'confirmed' | 'awaiting_facility' | 'requires_human_review' | 'failed';
  reviewId: string | null;
}

/**
 * The appointment-scheduling workflow (spec §21 / plan Phase 3 Epic 3.5): submit
 * the request (via API/EDI or the deferred Playwright browser-automation worker,
 * §21.4) → resolve the attempt → raise a human review when the result is
 * uncertain. Durable and retryable; an uncertain portal automation NEVER
 * self-confirms — it escalates to a person (§26.8).
 */
export async function appointmentSchedulingWorkflow(
  input: AppointmentSchedulingInput,
): Promise<AppointmentSchedulingResult> {
  const submission = await submitAppointmentRequest(input);
  if (!submission.submitted) {
    return { appointmentId: input.appointmentId, status: 'failed', reviewId: null };
  }
  const attempt = await attemptScheduling(input);
  if (attempt.outcome === 'requires_human_review') {
    const review = await raiseAppointmentReview(input);
    return { appointmentId: input.appointmentId, status: 'requires_human_review', reviewId: review.reviewId };
  }
  return { appointmentId: input.appointmentId, status: attempt.outcome, reviewId: null };
}

export interface RecoverLoadResult {
  loadId: string;
  status: 'rematching' | 'escalated';
  replacementCandidates: number;
}

/**
 * The carrier-falloff re-cover workflow (spec §27.3 / plan Phase 4): mark falloff →
 * release reservation → notify broker → recalculate pickup feasibility → restart
 * matching → contact replacement candidates → update shipper. Durable and
 * retryable: each step is an idempotent activity, and a load with no replacement
 * capacity escalates to a human rather than being silently left uncovered.
 */
export async function recoverLoadWorkflow(
  input: RecoverLoadInput & { availabilityId?: string },
): Promise<RecoverLoadResult> {
  await markFalloff(input);
  await releaseFalloffReservation(input);
  await notifyBrokerFalloff(input);
  await recalcPickupFeasibility(input);

  const { replacementCandidates } = await restartMatching(input);
  if (replacementCandidates === 0) {
    return { loadId: input.loadId, status: 'escalated', replacementCandidates: 0 };
  }

  await contactReplacements(input);
  await updateShipper(input);
  return { loadId: input.loadId, status: 'rematching', replacementCandidates };
}
