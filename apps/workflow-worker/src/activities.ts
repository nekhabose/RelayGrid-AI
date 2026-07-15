/**
 * Activities are the only place workflows may perform side effects (I/O, calls
 * to domain services). They must be idempotent (spec §27.2) because Temporal may
 * retry them after failures. In production each activity calls the corresponding
 * RelayGrid application service (LoadService, MatchingService, BookingService,
 * ...) over the injected client; the signatures below are those seams.
 */

export async function recordPingHandled(input: {
  pingId: string;
}): Promise<{ pingId: string; handledAt: string }> {
  return { pingId: input.pingId, handledAt: new Date().toISOString() };
}

// --- Cover-load workflow activities (spec §27.3 / plan Epic 1.11) ---

export interface CoverLoadInput {
  tenantId: string;
  loadId: string;
  correlationId: string;
}

/** Step 1: validate the load is coverable (delegates to LoadService). */
export async function validateLoad(input: CoverLoadInput): Promise<{ ok: boolean }> {
  return { ok: Boolean(input.loadId) };
}

/** Steps 2–3: generate ranked candidates (delegates to MatchingService). */
export async function generateCandidates(
  _input: CoverLoadInput,
): Promise<{ candidateCount: number }> {
  return { candidateCount: 0 };
}

/**
 * Steps 4–6: run outreach + negotiation waves. In production this delegates to
 * `OutreachService.planWave` (durable, idempotent per wave — the §14.3 contact
 * protections) and `NegotiationService`, raising a `ReviewService` approval when
 * a carrier ask exceeds authority. A returned `agreedRateCents: null` with a
 * non-null `availabilityId` means the workflow must wait on the human-approval
 * signal (fed by the `review.completed` event) before booking.
 */
export async function runOutreachAndNegotiate(
  _input: CoverLoadInput,
): Promise<{ agreedRateCents: number | null; availabilityId: string | null }> {
  return { agreedRateCents: null, availabilityId: null };
}

/** Steps 7–10: reserve + book exactly one carrier (delegates to BookingService). */
export async function reserveAndBook(
  _input: CoverLoadInput & { availabilityId: string; agreedRateCents: number },
): Promise<{ bookingId: string | null }> {
  return { bookingId: null };
}

/** Step 14: hand off to the tracking workflow. */
export async function startTracking(
  input: CoverLoadInput & { bookingId: string },
): Promise<{ trackingId: string }> {
  return { trackingId: `track-${input.bookingId}` };
}

// --- Tracking-exception workflow activities (spec §27.3 / plan Phase 2) ---

export interface TrackingExceptionInput {
  tenantId: string;
  shipmentId: string;
  caseId: string;
  type: string;
  correlationId: string;
}

/**
 * Step 2: validate the raw signal is a real exception (delegates to
 * TrackingService — detection is deterministic, §20.4). A false positive short
 * circuits the workflow so we never call a driver for noise.
 */
export async function validateException(input: TrackingExceptionInput): Promise<{ valid: boolean }> {
  return { valid: Boolean(input.caseId) };
}

/** Step 3: attempt to reach the driver (voice/SMS through the telephony seam). */
export async function contactDriver(
  _input: TrackingExceptionInput,
): Promise<{ reached: boolean; newEta: string | null }> {
  return { reached: false, newEta: null };
}

/** Step 4: escalate to the carrier's dispatcher when the driver is unreachable. */
export async function contactDispatcher(
  _input: TrackingExceptionInput,
): Promise<{ reached: boolean; newEta: string | null }> {
  return { reached: false, newEta: null };
}

/** Step 5: push an updated ETA onto the shipment (delegates to TrackingService). */
export async function updateEta(
  _input: TrackingExceptionInput & { newEta: string | null },
): Promise<{ updated: boolean }> {
  return { updated: false };
}

/** Step 6: alert the broker of the exception and its resolution status. */
export async function notifyBroker(_input: TrackingExceptionInput): Promise<{ notified: boolean }> {
  return { notified: true };
}

/** Step 7: reschedule the delivery/pickup appointment if the ETA slipped (§21). */
export async function rescheduleAppointment(
  _input: TrackingExceptionInput,
): Promise<{ rescheduled: boolean }> {
  return { rescheduled: false };
}

/**
 * Step 8: close the case, or escalate it to a human when automated contact
 * failed (delegates to TrackingService.resolveException / ReviewService).
 */
export async function closeOrEscalateCase(
  _input: TrackingExceptionInput & { resolved: boolean },
): Promise<{ status: 'resolved' | 'escalated' }> {
  return { status: _input.resolved ? 'resolved' : 'escalated' };
}

// --- Appointment-scheduling workflow activities (spec §21 / plan Phase 3 Epic 3.5) ---

export interface AppointmentSchedulingInput {
  tenantId: string;
  appointmentId: string;
  loadId: string;
  schedulingChannel: string;
  correlationId: string;
}

/**
 * Step 1: submit the scheduling request (delegates to AppointmentService.request).
 * For an API/EDI facility this is a direct call; for a portal-without-API it hands
 * the job to the Playwright browser-automation worker seam (§21.4) — the credential
 * vault + screenshot-evidence worker that this environment can't host.
 */
export async function submitAppointmentRequest(
  input: AppointmentSchedulingInput,
): Promise<{ submitted: boolean }> {
  return { submitted: Boolean(input.appointmentId) };
}

/**
 * Step 2: resolve the attempt (delegates to AppointmentService.submitAttempt —
 * `decideAppointmentOutcome` is deterministic, §21.3/§21.4). An uncertain
 * browser-automation result returns `requires_human_review` rather than
 * self-confirming.
 */
export async function attemptScheduling(
  _input: AppointmentSchedulingInput,
): Promise<{ outcome: 'confirmed' | 'awaiting_facility' | 'requires_human_review' | 'failed' }> {
  return { outcome: 'awaiting_facility' };
}

/** Step 3: raise a human review for an uncertain result (delegates to ReviewService). */
export async function raiseAppointmentReview(
  _input: AppointmentSchedulingInput,
): Promise<{ reviewId: string | null }> {
  return { reviewId: null };
}

// --- Carrier-falloff re-cover workflow activities (spec §27.3 / plan Phase 4) ---

export interface RecoverLoadInput {
  tenantId: string;
  loadId: string;
  correlationId: string;
}

/** Step 1: mark the falloff (delegates to RecoveryService — moves the load back to sourcing). */
export async function markFalloff(input: RecoverLoadInput): Promise<{ marked: boolean }> {
  return { marked: Boolean(input.loadId) };
}

/** Step 2: release the fallen carrier's reservation (delegates to the booking store). */
export async function releaseFalloffReservation(
  _input: RecoverLoadInput & { availabilityId?: string },
): Promise<{ released: boolean }> {
  return { released: true };
}

/** Step 3: notify the broker of the falloff and recovery start. */
export async function notifyBrokerFalloff(_input: RecoverLoadInput): Promise<{ notified: boolean }> {
  return { notified: true };
}

/** Step 4: recalculate pickup feasibility for the now-uncovered load. */
export async function recalcPickupFeasibility(
  _input: RecoverLoadInput,
): Promise<{ feasible: boolean }> {
  return { feasible: true };
}

/** Step 5: restart matching to find replacement candidates (delegates to MatchingService). */
export async function restartMatching(
  _input: RecoverLoadInput,
): Promise<{ replacementCandidates: number }> {
  return { replacementCandidates: 0 };
}

/** Step 6: contact replacement candidates (delegates to OutreachService). */
export async function contactReplacements(
  _input: RecoverLoadInput,
): Promise<{ contacted: number }> {
  return { contacted: 0 };
}

/** Step 7: update the shipper if the recovery affects the delivery commitment. */
export async function updateShipper(_input: RecoverLoadInput): Promise<{ updated: boolean }> {
  return { updated: false };
}
