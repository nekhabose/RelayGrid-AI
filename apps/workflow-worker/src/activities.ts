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
