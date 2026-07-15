import type { Money } from './primitives';
import { haversineMiles } from './primitives';
import type { Load } from './load';
import type { Carrier } from './carrier';
import type { TruckAvailability } from './availability';
import { checkFreshness } from './availability';

/**
 * Matching engine (spec §13). All scoring is DETERMINISTIC and pure — the LLM is
 * used only to phrase the natural-language explanation, never to decide
 * eligibility or rank (plan Epic 1.5). This encodes the ten-stage pipeline
 * (§13.1) as: hard-constraint filter → feasibility → soft scoring → rank →
 * explanation inputs → outreach eligibility.
 */

export interface MatchCandidate {
  carrier: Carrier;
  availability: TruckAvailability;
}

/** Tenant-tunable soft-signal weights (§13.5). Must sum to > 0. */
export interface ScoringWeights {
  deadhead: number;
  rate: number;
  preference: number;
  relationship: number;
  eta: number;
  risk: number;
}

export const DEFAULT_WEIGHTS: ScoringWeights = {
  deadhead: 0.3,
  rate: 0.25,
  preference: 0.15,
  relationship: 0.15,
  eta: 0.1,
  risk: 0.05,
};

export interface MatchContext {
  nowMs: number;
  /** Tenant freshness threshold for availability (§12.4). */
  freshnessMaxAgeMs: number;
  /** Reject candidates whose risk score exceeds this (§13.2). */
  maxRiskScore: number;
  /** Average speed used to estimate pickup ETA from deadhead miles. */
  avgSpeedMph?: number;
  weights?: ScoringWeights;
}

export interface ScoreComponents {
  deadhead: number;
  rate: number;
  preference: number;
  relationship: number;
  eta: number;
  risk: number;
}

export interface MatchResult {
  carrierId: string;
  availabilityId: string;
  eligible: boolean;
  rejectionReasons: string[];
  score: number;
  rank: number;
  components: ScoreComponents;
  recommendedOffer: Money;
  estimatedDeadheadMiles: number;
  estimatedPickupArrival: string | null;
  confidence: number;
  riskFlags: string[];
  /** Structured inputs the ai-gateway turns into a human explanation (§4.7). */
  explanationInputs: Record<string, unknown>;
}

/**
 * Hard-constraint filter (§13.2). Returns every reason a candidate is
 * definitively ineligible; an empty array means eligible. Reasons are explicit
 * so the mandatory explanation (§4.7) can cite them.
 */
export function hardConstraintReasons(
  load: Load,
  candidate: MatchCandidate,
  ctx: MatchContext,
): string[] {
  const reasons: string[] = [];
  const { carrier, availability } = candidate;

  if (carrier.blocked || carrier.status === 'blocked') reasons.push('carrier is blocked');
  if (carrier.status === 'suspended') reasons.push('carrier authority is suspended');
  if (!carrier.equipmentTypes.includes(load.equipment)) {
    reasons.push(`equipment mismatch (needs ${load.equipment})`);
  }
  if (availability.equipment !== load.equipment) {
    reasons.push(`available truck is ${availability.equipment}, load needs ${load.equipment}`);
  }
  const freshness = checkFreshness(availability, ctx.nowMs, ctx.freshnessMaxAgeMs);
  if (!freshness.fresh) reasons.push(`availability not usable: ${freshness.reason}`);

  // Feasibility: the truck must be free before the pickup window closes.
  if (Date.parse(availability.availableFrom) > Date.parse(load.pickup.windowEnd)) {
    reasons.push('truck not free before pickup window closes');
  }
  // Geographic restriction: carrier must operate in the pickup state.
  if (
    carrier.operatingStates.length > 0 &&
    !carrier.operatingStates.includes(load.pickup.state)
  ) {
    reasons.push(`carrier does not operate in pickup state ${load.pickup.state}`);
  }
  if (carrier.riskScore > ctx.maxRiskScore) {
    reasons.push('carrier risk exceeds threshold');
  }
  return reasons;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/**
 * Score an eligible candidate's soft signals (§13.3) into 0..1 components and a
 * weighted total. Deterministic: identical inputs always yield an identical
 * score, which the re-ranking-after-response flow (§13.5) depends on.
 */
export function scoreCandidate(
  load: Load,
  candidate: MatchCandidate,
  ctx: MatchContext,
): { total: number; components: ScoreComponents; deadheadMiles: number } {
  const weights = ctx.weights ?? DEFAULT_WEIGHTS;
  const { carrier, availability } = candidate;
  const deadheadMiles = haversineMiles(availability.origin, load.pickup.location);

  // Deadhead: 0 mi → 1.0, decaying to ~0 by 500 mi.
  const deadhead = clamp01(1 - deadheadMiles / 500);
  // Rate: prefers carriers whose lane runs toward the load's destination.
  const destPref =
    availability.destinationState && availability.destinationState === load.delivery.state
      ? 1
      : 0.5;
  const rate = destPref;
  const preference = carrier.preferred ? 1 : 0.4;
  const relationship = clamp01(
    0.5 * carrier.acceptanceRate + 0.5 * carrier.onTimeDeliveryRate,
  );
  const speed = ctx.avgSpeedMph ?? 50;
  const etaHours = deadheadMiles / speed;
  const eta = clamp01(1 - etaHours / 24);
  const risk = clamp01(1 - carrier.riskScore);

  const wsum =
    weights.deadhead + weights.rate + weights.preference + weights.relationship + weights.eta + weights.risk;
  const total =
    (weights.deadhead * deadhead +
      weights.rate * rate +
      weights.preference * preference +
      weights.relationship * relationship +
      weights.eta * eta +
      weights.risk * risk) /
    (wsum || 1);

  return {
    total,
    components: { deadhead, rate, preference, relationship, eta, risk },
    deadheadMiles,
  };
}

function riskFlags(carrier: Carrier, ctx: MatchContext): string[] {
  const flags: string[] = [];
  if (carrier.riskScore > ctx.maxRiskScore * 0.7) flags.push('elevated_risk_score');
  if (carrier.acceptanceRate < 0.3) flags.push('low_acceptance_history');
  if (carrier.onTimeDeliveryRate < 0.8) flags.push('below_target_on_time');
  return flags;
}

/**
 * Full match pass over candidates: filter, score, rank. Ineligible candidates
 * are retained with their rejection reasons (§13.4) but sorted after every
 * eligible one. Only eligible results are outreach-eligible (§13.1 stage 10).
 */
export function rankMatches(
  load: Load,
  candidates: MatchCandidate[],
  ctx: MatchContext,
): MatchResult[] {
  const speed = ctx.avgSpeedMph ?? 50;
  const scored = candidates.map((candidate): Omit<MatchResult, 'rank'> => {
    const reasons = hardConstraintReasons(load, candidate, ctx);
    const eligible = reasons.length === 0;
    const { total, components, deadheadMiles } = scoreCandidate(load, candidate, ctx);

    // Recommend an offer between target and max, discounted for a strong match.
    const spread = load.maxRate.cents - load.targetRate.cents;
    const recommendedCents = Math.round(load.targetRate.cents + spread * (1 - total));
    const arrivalMs =
      ctx.nowMs + Math.round((deadheadMiles / speed) * 3_600_000);

    return {
      carrierId: candidate.carrier.id,
      availabilityId: candidate.availability.id,
      eligible,
      rejectionReasons: reasons,
      score: eligible ? Number(total.toFixed(4)) : 0,
      components,
      recommendedOffer: { cents: recommendedCents, currency: load.targetRate.currency },
      estimatedDeadheadMiles: Number(deadheadMiles.toFixed(1)),
      estimatedPickupArrival: eligible ? new Date(arrivalMs).toISOString() : null,
      confidence: eligible ? Number(clamp01(0.4 + 0.6 * total).toFixed(3)) : 0,
      riskFlags: riskFlags(candidate.carrier, ctx),
      explanationInputs: {
        loadReference: load.reference,
        carrierName: candidate.carrier.legalName,
        deadheadMiles: Number(deadheadMiles.toFixed(1)),
        preferred: candidate.carrier.preferred,
        onTimeDeliveryRate: candidate.carrier.onTimeDeliveryRate,
        scoreComponents: components,
        rejectionReasons: reasons,
      },
    };
  });

  scored.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return b.score - a.score;
  });

  return scored.map((result, i) => ({ ...result, rank: i + 1 }));
}
