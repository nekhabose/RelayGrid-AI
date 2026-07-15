import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';
import { StateMachine } from './state-machine';
import type { Load } from './load';
import type { Carrier } from './carrier';
import type { TruckAvailability } from './availability';
import { hardConstraintReasons, scoreCandidate, type MatchContext } from './matching';

/**
 * Carrier-facing load recommendations & offers (spec §13 inverted for the
 * carrier side, §18 for negotiation / plan Phase 3 Epic 3.3). The dispatcher
 * side pushes recommended OPEN loads to a carrier's available truck and makes an
 * offer; a carrier reply drives the SAME deterministic negotiation policy the
 * broker side uses (`decideCounter`) — no new rate math, no model-invented
 * rates (§26.7). Ranking reuses the deterministic matching scorer so an eligible
 * load is scored identically on both sides of the marketplace.
 */

export interface CarrierLoadRecommendation {
  loadId: string;
  reference: string;
  eligible: boolean;
  rejectionReasons: string[];
  score: number;
  rank: number;
  estimatedDeadheadMiles: number;
  /** Suggested opening offer to the carrier, in integer cents. */
  recommendedOfferCents: number;
}

/**
 * Rank a set of open loads for one carrier's available truck (the carrier-side
 * mirror of `rankMatches`). Reuses `hardConstraintReasons` + `scoreCandidate` so
 * eligibility and score are identical to the broker-side pipeline. Ineligible
 * loads are retained with reasons but sorted last.
 */
export function rankLoadsForCarrier(
  loads: Load[],
  carrier: Carrier,
  availability: TruckAvailability,
  ctx: MatchContext,
): CarrierLoadRecommendation[] {
  const scored = loads.map((load): Omit<CarrierLoadRecommendation, 'rank'> => {
    const reasons = hardConstraintReasons(load, { carrier, availability }, ctx);
    const eligible = reasons.length === 0;
    const { total, deadheadMiles } = scoreCandidate(load, { carrier, availability }, ctx);
    const spread = load.maxRate.cents - load.targetRate.cents;
    // Open the offer near target for a strong match, closer to max for a weak one.
    const recommendedOfferCents = Math.round(load.targetRate.cents + spread * (1 - total));
    return {
      loadId: load.id,
      reference: load.reference,
      eligible,
      rejectionReasons: reasons,
      score: eligible ? Number(total.toFixed(4)) : 0,
      estimatedDeadheadMiles: Number(deadheadMiles.toFixed(1)),
      recommendedOfferCents,
    };
  });
  scored.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return b.score - a.score;
  });
  return scored.map((r, i) => ({ ...r, rank: i + 1 }));
}

/** Carrier offer lifecycle (§18.1, carrier-initiated variant). */
export const OFFER_STATUSES = ['sent', 'viewed', 'countered', 'accepted', 'declined', 'expired'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const offerStateMachine = new StateMachine<OfferStatus>({
  sent: ['viewed', 'countered', 'accepted', 'declined', 'expired'],
  viewed: ['countered', 'accepted', 'declined', 'expired'],
  countered: ['countered', 'accepted', 'declined', 'expired'],
  accepted: [],
  declined: [],
  expired: [],
});

export interface CarrierOffer extends TenantOwned {
  id: string;
  tenantId: string;
  carrierId: string;
  loadId: string;
  availabilityId: string;
  channel: string;
  offeredRateCents: number;
  lastCarrierAskCents: number | null;
  status: OfferStatus;
  createdAt: string;
  version: number;
}

export interface NewCarrierOfferInput {
  id: string;
  tenantId: string;
  carrierId: string;
  loadId: string;
  availabilityId: string;
  channel: string;
  offeredRateCents: number;
  now: string;
}

export function createCarrierOffer(input: NewCarrierOfferInput): CarrierOffer {
  const issues: string[] = [];
  if (!input.carrierId.trim()) issues.push('carrierId is required');
  if (!input.loadId.trim()) issues.push('loadId is required');
  if (!Number.isFinite(input.offeredRateCents) || input.offeredRateCents <= 0) {
    issues.push('offeredRateCents must be a positive amount');
  }
  if (issues.length > 0) throw new ValidationError('Offer failed validation', issues);
  return {
    id: input.id,
    tenantId: input.tenantId,
    carrierId: input.carrierId,
    loadId: input.loadId,
    availabilityId: input.availabilityId,
    channel: input.channel,
    offeredRateCents: input.offeredRateCents,
    lastCarrierAskCents: null,
    status: 'sent',
    createdAt: input.now,
    version: 1,
  };
}

/** Record a carrier counter (§18.1). Transitions to `countered`; pure. */
export function applyOfferCounter(offer: CarrierOffer, carrierAskCents: number): CarrierOffer {
  const status = offerStateMachine.assertTransition(offer.status, 'countered');
  return { ...offer, status, lastCarrierAskCents: carrierAskCents, version: offer.version + 1 };
}

/** Move an offer to a terminal status (accepted/declined/expired/viewed). Pure. */
export function applyOfferStatus(
  offer: CarrierOffer,
  to: Extract<OfferStatus, 'viewed' | 'accepted' | 'declined' | 'expired'>,
  agreedRateCents?: number,
): CarrierOffer {
  const status = offerStateMachine.assertTransition(offer.status, to);
  return {
    ...offer,
    status,
    offeredRateCents: to === 'accepted' && agreedRateCents ? agreedRateCents : offer.offeredRateCents,
    version: offer.version + 1,
  };
}
