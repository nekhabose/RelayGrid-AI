import type { Load } from './load';
import type { Carrier } from './carrier';
import type { TruckAvailability } from './availability';
import { hardConstraintReasons, scoreCandidate, type MatchContext } from './matching';
import type { LaneRateSummary } from './relationship';

/**
 * Two-sided marketplace core (spec §42 Phase 4, §18/§36.2). Three deterministic
 * building blocks, all reusing the Phase 1 matching scorer so a load↔truck pair
 * is scored IDENTICALLY on both sides:
 *
 *   - Shared match graph: bilateral edges between open loads and available
 *     trucks, each scored once and exposed to broker and carrier alike.
 *   - Rate recommendation: a booked-rate suggestion derived from lane history
 *     (§3.2) clamped to the load's own authority — never invented (§26.7).
 *   - Liquidity controls: a supply/demand read per lane that gates how much
 *     autonomy the negotiation policy may exercise.
 */

// --- Shared match graph ----------------------------------------------------

export interface MarketTruck {
  carrier: Carrier;
  availability: TruckAvailability;
}

export interface MatchEdge {
  loadId: string;
  loadReference: string;
  carrierId: string;
  availabilityId: string;
  eligible: boolean;
  score: number;
  deadheadMiles: number;
  rejectionReasons: string[];
}

export interface MatchGraph {
  edges: MatchEdge[];
  /** Per-load ranked truck ids (eligible only, best first). */
  loadToTrucks: Record<string, string[]>;
  /** Per-truck (availabilityId) ranked load ids (eligible only, best first). */
  truckToLoads: Record<string, string[]>;
  stats: { loads: number; trucks: number; eligibleEdges: number };
}

/**
 * Build the shared match graph across every open load and available truck. Each
 * edge is scored once via the deterministic matching scorer; the same score is
 * surfaced to both sides of the marketplace. Ineligible edges are retained with
 * reasons but excluded from the ranked adjacency lists.
 */
export function buildMatchGraph(loads: Load[], trucks: MarketTruck[], ctx: MatchContext): MatchGraph {
  const edges: MatchEdge[] = [];
  for (const load of loads) {
    for (const truck of trucks) {
      const reasons = hardConstraintReasons(load, truck, ctx);
      const eligible = reasons.length === 0;
      const { total, deadheadMiles } = scoreCandidate(load, truck, ctx);
      edges.push({
        loadId: load.id,
        loadReference: load.reference,
        carrierId: truck.carrier.id,
        availabilityId: truck.availability.id,
        eligible,
        score: eligible ? Number(total.toFixed(4)) : 0,
        deadheadMiles: Number(deadheadMiles.toFixed(1)),
        rejectionReasons: reasons,
      });
    }
  }

  const loadToTrucks: Record<string, string[]> = {};
  const truckToLoads: Record<string, string[]> = {};
  const eligible = edges.filter((e) => e.eligible).sort((a, b) => b.score - a.score);
  for (const edge of eligible) {
    (loadToTrucks[edge.loadId] ??= []).push(edge.availabilityId);
    (truckToLoads[edge.availabilityId] ??= []).push(edge.loadId);
  }

  return {
    edges,
    loadToTrucks,
    truckToLoads,
    stats: { loads: loads.length, trucks: trucks.length, eligibleEdges: eligible.length },
  };
}

// --- Rate recommendation (§18, §36.2) --------------------------------------

export type RateBasis = 'lane_history' | 'load_target' | 'load_max_clamped';

export interface RateRecommendation {
  recommendedCents: number;
  floorCents: number;
  ceilingCents: number;
  basis: RateBasis;
  /** 0..1 — grows with the number of lane observations backing the number. */
  confidence: number;
  rationale: string;
}

/**
 * Recommend an opening/booked rate for a load. Prefers the lane's historical
 * median (§3.2) when enough observations exist, otherwise the load's own target.
 * The result is ALWAYS clamped to [target, max] so a recommendation can never
 * exceed the broker's authority, and the number is derived from data — never
 * produced by a model (§26.7).
 */
export function recommendRate(
  load: { targetRateCents: number; maxRateCents: number },
  lane: LaneRateSummary | null,
  options: { minObservations?: number } = {},
): RateRecommendation {
  const minObs = options.minObservations ?? 3;
  const target = load.targetRateCents;
  const max = load.maxRateCents;
  const clamp = (n: number) => Math.min(max, Math.max(target, Math.round(n)));

  if (lane && lane.observations >= minObs && lane.medianCents > 0) {
    const recommended = clamp(lane.medianCents);
    const basis: RateBasis = recommended === lane.medianCents ? 'lane_history' : 'load_max_clamped';
    // Confidence approaches ~0.9 as observations grow (10 obs ≈ 0.83).
    const confidence = Number(Math.min(0.9, lane.observations / (lane.observations + 2)).toFixed(3));
    return {
      recommendedCents: recommended,
      floorCents: clamp(lane.p25Cents || target),
      ceilingCents: clamp(lane.p75Cents || max),
      basis,
      confidence,
      rationale: `lane median ${lane.medianCents}¢ over ${lane.observations} obs, clamped to authority`,
    };
  }

  return {
    recommendedCents: target,
    floorCents: target,
    ceilingCents: max,
    basis: 'load_target',
    confidence: 0.3,
    rationale: 'insufficient lane history; defaulting to load target rate',
  };
}

// --- Marketplace liquidity controls ----------------------------------------

export type LiquidityBand = 'tight' | 'balanced' | 'loose';

export interface LiquidityAssessment {
  openLoads: number;
  availableTrucks: number;
  /** trucks per open load. */
  ratio: number;
  band: LiquidityBand;
  /**
   * When supply is TIGHT (few trucks per load), autonomous rate concessions are
   * disabled — a scarce-capacity negotiation should route to a human rather than
   * let the agent bid the rate up on its own (a marketplace trust control).
   */
  autoNegotiationAllowed: boolean;
  rationale: string;
}

/** Deterministic supply/demand read used to gate marketplace autonomy. */
export function assessLiquidity(input: { openLoads: number; availableTrucks: number }): LiquidityAssessment {
  const openLoads = Math.max(0, input.openLoads);
  const availableTrucks = Math.max(0, input.availableTrucks);
  const ratio = openLoads === 0 ? availableTrucks : Number((availableTrucks / openLoads).toFixed(3));

  let band: LiquidityBand;
  if (openLoads > 0 && ratio < 0.75) band = 'tight';
  else if (ratio > 1.5) band = 'loose';
  else band = 'balanced';

  return {
    openLoads,
    availableTrucks,
    ratio,
    band,
    autoNegotiationAllowed: band !== 'tight',
    rationale:
      band === 'tight'
        ? 'capacity scarce for open demand; hold autonomous concessions for human review'
        : band === 'loose'
          ? 'ample capacity; autonomous negotiation favored'
          : 'supply and demand balanced',
  };
}
