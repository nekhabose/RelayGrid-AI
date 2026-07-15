import { ConflictError } from '@relaygrid/contracts';

/**
 * Human-in-the-loop escalation triggers (spec §24.1). Detection is deterministic
 * so a low-confidence, out-of-authority, or ambiguous situation always routes to
 * a human rather than being resolved by the model (plan Epic 1.9).
 */

export const ESCALATION_TRIGGERS = [
  'human_requested',
  'low_confidence',
  'rate_exceeds_authority',
  'verification_failed',
  'ambiguous_instructions',
  'tool_failure',
  'conflicting_records',
  'high_fraud_risk',
] as const;

export type EscalationTrigger = (typeof ESCALATION_TRIGGERS)[number];

export interface EscalationSignals {
  humanRequested?: boolean;
  confidence?: number;
  confidenceThreshold?: number;
  askCents?: number;
  maxApprovedCents?: number;
  verificationPassed?: boolean;
  ambiguous?: boolean;
  toolFailed?: boolean;
  recordsConflict?: boolean;
  fraudScore?: number;
  fraudThreshold?: number;
}

/**
 * Return every escalation trigger the signals fire, highest-priority first. An
 * empty array means the agent may proceed autonomously.
 */
export function detectEscalations(signals: EscalationSignals): EscalationTrigger[] {
  const triggers: EscalationTrigger[] = [];
  if (signals.humanRequested) triggers.push('human_requested');
  if (
    signals.askCents !== undefined &&
    signals.maxApprovedCents !== undefined &&
    signals.askCents > signals.maxApprovedCents
  ) {
    triggers.push('rate_exceeds_authority');
  }
  if (signals.verificationPassed === false) triggers.push('verification_failed');
  if (
    signals.fraudScore !== undefined &&
    signals.fraudThreshold !== undefined &&
    signals.fraudScore > signals.fraudThreshold
  ) {
    triggers.push('high_fraud_risk');
  }
  if (
    signals.confidence !== undefined &&
    signals.confidenceThreshold !== undefined &&
    signals.confidence < signals.confidenceThreshold
  ) {
    triggers.push('low_confidence');
  }
  if (signals.ambiguous) triggers.push('ambiguous_instructions');
  if (signals.recordsConflict) triggers.push('conflicting_records');
  if (signals.toolFailed) triggers.push('tool_failure');
  return triggers;
}

export const REVIEW_STATUSES = ['pending', 'approved', 'rejected', 'expired'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export type ReviewKind = 'rate_approval' | 'high_risk_booking' | 'autonomous_override';

/** An item in the approval queue (spec §24.3). Versioned for optimistic locking
 * (§18.4) so two operators can never decide the same review concurrently. */
export interface ReviewRequest {
  id: string;
  tenantId: string;
  kind: ReviewKind;
  loadId: string;
  triggers: EscalationTrigger[];
  status: ReviewStatus;
  requestedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  /** Optional rate the operator approved (rate_approval reviews, §24.3). */
  approvedRateCents: number | null;
  context: Record<string, unknown>;
  version: number;
}

export interface NewReviewInput {
  id: string;
  tenantId: string;
  kind: ReviewKind;
  loadId: string;
  triggers: EscalationTrigger[];
  now: string;
  context?: Record<string, unknown>;
}

/** Create a pending approval-queue item (spec §24.3). */
export function createReview(input: NewReviewInput): ReviewRequest {
  return {
    id: input.id,
    tenantId: input.tenantId,
    kind: input.kind,
    loadId: input.loadId,
    triggers: input.triggers,
    status: 'pending',
    requestedAt: input.now,
    decidedAt: null,
    decidedBy: null,
    approvedRateCents: null,
    context: input.context ?? {},
    version: 1,
  };
}

export interface ReviewDecisionInput {
  approve: boolean;
  decidedBy: string;
  now: string;
  /** Required when approving a rate_approval review. */
  approvedRateCents?: number;
}

/**
 * Apply a human decision to a review, bumping the version. Deciding anything but
 * a `pending` review is a conflict — the guard here is the last line of defense
 * behind the service's optimistic-lock update, so a double-decision can never
 * silently overwrite the first.
 */
export function decideReview(review: ReviewRequest, decision: ReviewDecisionInput): ReviewRequest {
  if (review.status !== 'pending') {
    // ConflictError (code 'conflict') maps to HTTP 409 at the edge.
    throw new ConflictError(`review ${review.id} is already ${review.status}`);
  }
  return {
    ...review,
    status: decision.approve ? 'approved' : 'rejected',
    decidedAt: decision.now,
    decidedBy: decision.decidedBy,
    approvedRateCents: decision.approve ? (decision.approvedRateCents ?? null) : null,
    version: review.version + 1,
  };
}
