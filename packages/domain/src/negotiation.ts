import { StateMachine } from './state-machine';

/**
 * Negotiation engine (spec §18). The state machine (§18.1) and the policy
 * controls (§18.3) are pure and deterministic: an LLM may *propose* a number,
 * but `decideCounter` is what actually decides — clamping to authority, counter
 * limits, and the approval threshold. Authoritative rate facts never come from
 * model output (plan Epic 1.8, §26.7).
 */

export const NEGOTIATION_STATUSES = [
  'not_started',
  'initial_offer_sent',
  'carrier_countered',
  'broker_countered',
  'awaiting_broker_approval',
  'awaiting_carrier_response',
  'verbal_acceptance',
  'agreed',
  'rejected',
  'expired',
  'cancelled',
] as const;

export type NegotiationStatus = (typeof NEGOTIATION_STATUSES)[number];

/** Legal negotiation transitions (spec §18.1). */
export const negotiationStateMachine = new StateMachine<NegotiationStatus>({
  not_started: ['initial_offer_sent', 'cancelled'],
  initial_offer_sent: ['carrier_countered', 'awaiting_carrier_response', 'verbal_acceptance', 'rejected', 'expired', 'cancelled'],
  awaiting_carrier_response: ['carrier_countered', 'verbal_acceptance', 'rejected', 'expired', 'cancelled'],
  carrier_countered: ['broker_countered', 'awaiting_broker_approval', 'verbal_acceptance', 'rejected', 'expired', 'cancelled'],
  broker_countered: ['carrier_countered', 'awaiting_carrier_response', 'verbal_acceptance', 'rejected', 'expired', 'cancelled'],
  awaiting_broker_approval: ['broker_countered', 'verbal_acceptance', 'rejected', 'cancelled'],
  verbal_acceptance: ['agreed', 'rejected', 'cancelled'],
  agreed: [],
  rejected: [],
  expired: [],
  cancelled: [],
});

/** Rule-based policy controls (spec §18.3). All amounts in integer cents. */
export interface NegotiationPolicy {
  openingOfferCents: number;
  targetCents: number;
  /** Maximum rate the broker is authorized to pay (authority ceiling). */
  maxApprovedCents: number;
  /** Cap on how much a single autonomous counter may raise the offer. */
  maxAutonomousIncrementCents: number;
  /** Maximum number of broker counters before escalation. */
  maxCounters: number;
  /** Above this rate, a human must approve even if within authority. */
  humanApprovalThresholdCents: number;
}

export interface NegotiationState {
  status: NegotiationStatus;
  /** Broker counters made so far. */
  round: number;
  lastBrokerOfferCents: number;
  lastCarrierAskCents: number | null;
}

export type NegotiationDecision =
  | { type: 'accept'; rateCents: number; reason: string }
  | { type: 'counter'; rateCents: number; reason: string }
  | { type: 'reject'; reason: string }
  | { type: 'escalate'; reason: string };

export function initialState(policy: NegotiationPolicy): NegotiationState {
  return {
    status: 'not_started',
    round: 0,
    lastBrokerOfferCents: policy.openingOfferCents,
    lastCarrierAskCents: null,
  };
}

/**
 * Decide the broker's response to a carrier's asking rate — the deterministic
 * core of the negotiation loop. An optional `modelProposalCents` (from the LLM)
 * is honored ONLY when it is within authority and does not exceed the carrier
 * ask; otherwise policy overrides it. Escalation is preferred over ever
 * exceeding authority.
 */
export function decideCounter(
  policy: NegotiationPolicy,
  state: NegotiationState,
  carrierAskCents: number,
  modelProposalCents?: number,
): NegotiationDecision {
  if (carrierAskCents <= 0) {
    return { type: 'reject', reason: 'invalid carrier ask' };
  }
  // Carrier asks at or below what we already offered (or below target) → accept.
  if (carrierAskCents <= Math.max(state.lastBrokerOfferCents, policy.targetCents)) {
    return {
      type: 'accept',
      rateCents: carrierAskCents,
      reason: 'carrier ask within current offer',
    };
  }
  // Beyond authority → never autonomously agree; escalate to a human (§24.1).
  if (carrierAskCents > policy.maxApprovedCents) {
    return { type: 'escalate', reason: 'carrier ask exceeds maximum approved rate' };
  }
  // Within authority but above the approval threshold → human approval (§18.3).
  if (carrierAskCents > policy.humanApprovalThresholdCents) {
    return { type: 'escalate', reason: 'carrier ask exceeds human approval threshold' };
  }
  // Out of autonomous counters → escalate rather than concede further.
  if (state.round >= policy.maxCounters) {
    return { type: 'escalate', reason: 'maximum autonomous counters reached' };
  }

  // Compute the next counter: raise by at most the autonomous increment, never
  // above authority and never above the carrier's ask.
  const ceiling = Math.min(policy.maxApprovedCents, carrierAskCents);
  let nextOffer = Math.min(state.lastBrokerOfferCents + policy.maxAutonomousIncrementCents, ceiling);

  // Respect a valid model proposal if it lands within [nextFloor, ceiling].
  if (
    modelProposalCents !== undefined &&
    modelProposalCents >= state.lastBrokerOfferCents &&
    modelProposalCents <= ceiling
  ) {
    nextOffer = modelProposalCents;
  }

  // If our best autonomous counter meets the ask, just accept it.
  if (nextOffer >= carrierAskCents) {
    return { type: 'accept', rateCents: carrierAskCents, reason: 'counter meets carrier ask' };
  }
  return { type: 'counter', rateCents: nextOffer, reason: 'within autonomous authority' };
}

/**
 * Apply a decision to the negotiation state, returning the next state. Pure — the
 * service persists it and writes the §18.5 audit record around this.
 */
export function applyDecision(
  state: NegotiationState,
  carrierAskCents: number,
  decision: NegotiationDecision,
): NegotiationState {
  const base: NegotiationState = { ...state, lastCarrierAskCents: carrierAskCents };
  switch (decision.type) {
    case 'accept':
      return { ...base, status: 'verbal_acceptance', lastBrokerOfferCents: decision.rateCents };
    case 'counter':
      return {
        ...base,
        status: 'broker_countered',
        round: state.round + 1,
        lastBrokerOfferCents: decision.rateCents,
      };
    case 'escalate':
      return { ...base, status: 'awaiting_broker_approval' };
    case 'reject':
      return { ...base, status: 'rejected' };
  }
}
