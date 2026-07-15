import { proxyActivities, defineSignal, setHandler, condition } from '@temporalio/workflow';
import type * as activities from './activities';
import type { CoverLoadInput } from './activities';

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
  // Phase 2 fills in GPS/check-call tracking; Phase 1 just proves the handoff.
  return { bookingId: input.bookingId, loadId: input.loadId };
}
