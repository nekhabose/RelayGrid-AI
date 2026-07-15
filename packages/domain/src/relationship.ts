import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';
import { normalizeState } from './primitives';

/**
 * Relationship memory & lane intelligence (spec §3.2 / plan Phase 4). Two
 * proprietary graphs the marketplace learns over time:
 *
 *   - CarrierRelationship: per-carrier interaction memory (offers, acceptances,
 *     bookings, falloffs, on-time deliveries) → acceptance/falloff/on-time and
 *     repeat-carrier rates (§36.1).
 *   - LaneStats: per-lane historical rate observations → a booked-rate model
 *     (mean/median/percentiles) that feeds deterministic rate recommendation.
 *
 * All aggregation is DETERMINISTIC and incremental — a model never rewrites the
 * memory (§26.7); it is derived purely from recorded outcomes and rate facts.
 */

// --- Carrier relationship memory ------------------------------------------

export interface CarrierRelationship extends TenantOwned {
  id: string;
  tenantId: string;
  carrierId: string;
  loadsOffered: number;
  loadsAccepted: number;
  loadsBooked: number;
  loadsFellOff: number;
  onTimeDeliveries: number;
  totalDeliveries: number;
  lastInteractionAt: string;
  createdAt: string;
  version: number;
}

export type RelationshipOutcome =
  | 'offered'
  | 'accepted'
  | 'booked'
  | 'fell_off'
  | 'delivered_on_time'
  | 'delivered_late';

export function newCarrierRelationship(input: {
  id: string;
  tenantId: string;
  carrierId: string;
  now: string;
}): CarrierRelationship {
  if (!input.carrierId.trim()) {
    throw new ValidationError('Relationship failed validation', ['carrierId is required']);
  }
  return {
    id: input.id,
    tenantId: input.tenantId,
    carrierId: input.carrierId,
    loadsOffered: 0,
    loadsAccepted: 0,
    loadsBooked: 0,
    loadsFellOff: 0,
    onTimeDeliveries: 0,
    totalDeliveries: 0,
    lastInteractionAt: input.now,
    createdAt: input.now,
    version: 1,
  };
}

/** Fold one interaction outcome into the relationship memory. Pure. */
export function applyRelationshipOutcome(
  rel: CarrierRelationship,
  outcome: RelationshipOutcome,
  now: string,
): CarrierRelationship {
  const next: CarrierRelationship = { ...rel, lastInteractionAt: now, version: rel.version + 1 };
  switch (outcome) {
    case 'offered':
      next.loadsOffered += 1;
      break;
    case 'accepted':
      next.loadsAccepted += 1;
      break;
    case 'booked':
      next.loadsBooked += 1;
      break;
    case 'fell_off':
      next.loadsFellOff += 1;
      break;
    case 'delivered_on_time':
      next.onTimeDeliveries += 1;
      next.totalDeliveries += 1;
      break;
    case 'delivered_late':
      next.totalDeliveries += 1;
      break;
  }
  return next;
}

export interface RelationshipSummary {
  carrierId: string;
  loadsOffered: number;
  loadsBooked: number;
  acceptanceRate: number;
  falloffRate: number;
  onTimeRate: number;
  /** A carrier is "repeat" once it has booked more than one load (§36.1). */
  repeat: boolean;
  lastInteractionAt: string;
}

function ratio(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Number((numerator / denominator).toFixed(4));
}

export function summarizeRelationship(rel: CarrierRelationship): RelationshipSummary {
  return {
    carrierId: rel.carrierId,
    loadsOffered: rel.loadsOffered,
    loadsBooked: rel.loadsBooked,
    acceptanceRate: ratio(rel.loadsAccepted, rel.loadsOffered),
    falloffRate: ratio(rel.loadsFellOff, rel.loadsBooked),
    onTimeRate: ratio(rel.onTimeDeliveries, rel.totalDeliveries),
    repeat: rel.loadsBooked > 1,
    lastInteractionAt: rel.lastInteractionAt,
  };
}

// --- Lane intelligence graph ----------------------------------------------

/** Canonical lane key: origin state → destination state @ equipment. */
export function laneKey(originState: string, destState: string, equipment: string): string {
  return `${normalizeState(originState)}->${normalizeState(destState)}@${equipment.trim().toLowerCase()}`;
}

export interface LaneStats extends TenantOwned {
  id: string; // == laneKey
  tenantId: string;
  originState: string;
  destState: string;
  equipment: string;
  observations: number;
  sumCents: number;
  minCents: number;
  maxCents: number;
  /** Bounded reservoir of recent booked rates, for a robust median (§3.2). */
  recentRatesCents: number[];
  lastObservedAt: string;
  createdAt: string;
  version: number;
}

const MAX_RECENT_RATES = 50;

export function newLaneStats(input: {
  tenantId: string;
  originState: string;
  destState: string;
  equipment: string;
  now: string;
}): LaneStats {
  return {
    id: laneKey(input.originState, input.destState, input.equipment),
    tenantId: input.tenantId,
    originState: normalizeState(input.originState),
    destState: normalizeState(input.destState),
    equipment: input.equipment.trim().toLowerCase(),
    observations: 0,
    sumCents: 0,
    minCents: 0,
    maxCents: 0,
    recentRatesCents: [],
    lastObservedAt: input.now,
    createdAt: input.now,
    version: 1,
  };
}

/** Record one booked-rate observation on a lane. Pure. */
export function applyRateObservation(lane: LaneStats, rateCents: number, now: string): LaneStats {
  if (!Number.isFinite(rateCents) || rateCents <= 0) {
    throw new ValidationError('Rate observation failed validation', ['rateCents must be positive']);
  }
  const recent = [...lane.recentRatesCents, Math.round(rateCents)].slice(-MAX_RECENT_RATES);
  return {
    ...lane,
    observations: lane.observations + 1,
    sumCents: lane.sumCents + Math.round(rateCents),
    minCents: lane.observations === 0 ? Math.round(rateCents) : Math.min(lane.minCents, Math.round(rateCents)),
    maxCents: lane.observations === 0 ? Math.round(rateCents) : Math.max(lane.maxCents, Math.round(rateCents)),
    recentRatesCents: recent,
    lastObservedAt: now,
    version: lane.version + 1,
  };
}

export interface LaneRateSummary {
  lane: string;
  observations: number;
  avgCents: number;
  minCents: number;
  maxCents: number;
  medianCents: number;
  p25Cents: number;
  p75Cents: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
  return sorted[idx]!;
}

/** Deterministic rate model for a lane (§3.2 historical rate model). */
export function summarizeLane(lane: LaneStats): LaneRateSummary {
  const sorted = [...lane.recentRatesCents].sort((a, b) => a - b);
  return {
    lane: lane.id,
    observations: lane.observations,
    avgCents: lane.observations > 0 ? Math.round(lane.sumCents / lane.observations) : 0,
    minCents: lane.minCents,
    maxCents: lane.maxCents,
    medianCents: percentile(sorted, 0.5),
    p25Cents: percentile(sorted, 0.25),
    p75Cents: percentile(sorted, 0.75),
  };
}
