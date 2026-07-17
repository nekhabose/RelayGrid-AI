import type { TenantOwned, Versioned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';
import { StateMachine } from './state-machine';
import type { AvailabilityCallExtraction, AvailabilityOutcome } from './availability-call';

/**
 * The persisted record of one outbound voice call to a carrier (spec §15, §27.3).
 * A `CarrierCall` is created when the call is placed (`initiated`) and settled
 * when the schema-validated extraction returns from the voice-service. It is the
 * durable, tenant-owned, versioned audit trail for the availability call — the
 * transcript-derived facts live only in `extraction`, which is always a
 * schema-validated object, never free-form model text.
 */

/** Call lifecycle (mirrors the telephony provider's call states, §15). */
export const CALL_STATUSES = [
  'initiated',
  'ringing',
  'answered',
  'completed',
  'failed',
  'no_answer',
] as const;

export type CallStatus = (typeof CALL_STATUSES)[number];

/** The purpose of the call — availability is use case 1; more will follow. */
export const CALL_PURPOSES = ['availability'] as const;
export type CallPurpose = (typeof CALL_PURPOSES)[number];

/** Legal call-lifecycle transitions. `completed`/`failed`/`no_answer` are terminal. */
export const callStateMachine = new StateMachine<CallStatus>({
  initiated: ['ringing', 'answered', 'failed', 'no_answer'],
  ringing: ['answered', 'failed', 'no_answer'],
  answered: ['completed', 'failed'],
  completed: [],
  failed: [],
  no_answer: [],
});

export interface CarrierCall extends TenantOwned, Versioned {
  id: string;
  tenantId: string;
  loadId: string;
  carrierId: string;
  /** The availability posting this call is chasing, when known. */
  availabilityId: string | null;
  purpose: CallPurpose;
  direction: 'outbound';
  status: CallStatus;
  /** Correlation id shared with the telephony provider + webhook (call lineage). */
  correlationId: string;
  /** The provider's call id (e.g. Twilio SID), set once the call is placed. */
  providerCallId: string | null;
  /** The schema-validated extraction, present only once the call settles. */
  extraction: AvailabilityCallExtraction | null;
  /** Convenience mirror of `extraction.outcome` for querying/indexing. */
  outcome: AvailabilityOutcome | null;
  startedAt: string;
  completedAt: string | null;
  version: number;
}

export interface NewCarrierCallInput {
  id: string;
  tenantId: string;
  loadId: string;
  carrierId: string;
  availabilityId?: string | null;
  correlationId: string;
  startedAt: string;
  purpose?: CallPurpose;
}

/** Create the `initiated` call record when the outbound call is placed. */
export function createCarrierCall(input: NewCarrierCallInput): CarrierCall {
  const issues: string[] = [];
  if (!input.loadId) issues.push('loadId is required');
  if (!input.carrierId) issues.push('carrierId is required');
  if (!input.correlationId) issues.push('correlationId is required');
  if (Number.isNaN(Date.parse(input.startedAt))) issues.push('startedAt must be an ISO timestamp');
  if (issues.length > 0) throw new ValidationError('CarrierCall failed validation', issues);

  return {
    id: input.id,
    tenantId: input.tenantId,
    loadId: input.loadId,
    carrierId: input.carrierId,
    availabilityId: input.availabilityId ?? null,
    purpose: input.purpose ?? 'availability',
    direction: 'outbound',
    status: 'initiated',
    correlationId: input.correlationId,
    providerCallId: null,
    extraction: null,
    outcome: null,
    startedAt: input.startedAt,
    completedAt: null,
    version: 1,
  };
}

/**
 * Attach the provider call id once the telephony provider accepts the call.
 * Returns a new record; the caller persists it with an optimistic-lock update.
 */
export function attachProviderCall(call: CarrierCall, providerCallId: string): CarrierCall {
  return { ...call, providerCallId, version: call.version + 1 };
}

/**
 * Settle a call with its schema-validated extraction (the webhook path). The
 * lifecycle transition is validated so an out-of-order/duplicate webhook cannot
 * force an illegal state (e.g. completing an already-terminal call). A
 * `no_answer`/`voicemail` extraction terminates the call in the matching
 * non-`completed` state so the record reflects that no one was reached.
 */
export function recordCallOutcome(
  call: CarrierCall,
  extraction: AvailabilityCallExtraction,
  completedAt: string,
): CarrierCall {
  const target: CallStatus =
    extraction.outcome === 'no_answer' || extraction.outcome === 'voicemail'
      ? 'no_answer'
      : 'completed';
  // A `completed` settle implies the call was answered; allow it directly from the
  // pre-answer states (fixture/no-media path) by treating them as `answered`. A
  // `no_answer` settle keeps the real status, so an already-answered call can
  // never be relabelled as unanswered. The state machine still rejects settling a
  // terminal call (duplicate/out-of-order webhook).
  const from: CallStatus =
    target === 'completed' && (call.status === 'initiated' || call.status === 'ringing')
      ? 'answered'
      : call.status;
  if (!callStateMachine.canTransition(from, target)) {
    throw new ValidationError('Illegal call transition', [
      `cannot settle a call in status ${call.status} as ${target}`,
    ]);
  }
  return {
    ...call,
    status: target,
    extraction,
    outcome: extraction.outcome,
    completedAt,
    version: call.version + 1,
  };
}
