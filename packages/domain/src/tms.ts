import { ValidationError } from '@relaygrid/contracts';
import type { FieldChange, Load, LoadStop } from './load';
import type { Money } from './primitives';
import { usd } from './primitives';

/**
 * TMS synchronization (spec §25, §45.6 / plan Phase 2). A TMS is the external
 * source of truth for a load's commercial and stop facts; RelayGrid mirrors it and
 * reconciles drift. Mapping (§25.2) is data-driven so provider-specific codes are
 * translated without new code, and reconciliation is deterministic so a divergence
 * on an already-committed load is FLAGGED for a human rather than silently applied.
 */

export interface TmsStopPayload {
  city: string;
  state: string;
  lat: number;
  lng: number;
  windowStart: string;
  windowEnd: string;
}

/** The canonical inbound TMS load shape (post webhook/poll deserialization). */
export interface TmsLoadPayload {
  externalId: string;
  reference?: string;
  equipment: string;
  commodity: string;
  weightLbs: number;
  hazmat?: boolean;
  teamRequired?: boolean;
  pickup: TmsStopPayload;
  delivery: TmsStopPayload;
  targetRateUsd: number;
  maxRateUsd: number;
  distanceMiles?: number;
}

/** Load fields normalized from a TMS payload, ready for `createLoad`/`reviseLoad`. */
export interface NormalizedTmsLoad {
  externalId: string;
  reference: string;
  equipment: string;
  commodity: string;
  weightLbs: number;
  hazmat: boolean;
  teamRequired: boolean;
  pickup: LoadStop;
  delivery: LoadStop;
  targetRate: Money;
  maxRate: Money;
  distanceMiles?: number;
}

function mapStop(kind: 'pickup' | 'delivery', s: TmsStopPayload): LoadStop {
  return {
    kind,
    city: s.city,
    state: s.state,
    location: { lat: s.lat, lng: s.lng },
    windowStart: s.windowStart,
    windowEnd: s.windowEnd,
  };
}

/**
 * Normalize a raw TMS payload into internal load fields, applying the connector's
 * mapping config (§25.2) to translate provider equipment codes (e.g. `V` →
 * `dry_van`). Unmapped codes pass through so `createLoad` validation is the single
 * choke point that rejects genuinely unknown equipment.
 */
export function mapTmsLoad(
  payload: TmsLoadPayload,
  mappingConfig: Record<string, string> = {},
): NormalizedTmsLoad {
  if (!payload.externalId?.trim()) throw new ValidationError('TMS payload missing externalId');
  const equipment = mappingConfig[payload.equipment] ?? payload.equipment;
  return {
    externalId: payload.externalId.trim(),
    reference: (payload.reference ?? payload.externalId).trim(),
    equipment,
    commodity: payload.commodity,
    weightLbs: payload.weightLbs,
    hazmat: payload.hazmat ?? false,
    teamRequired: payload.teamRequired ?? false,
    pickup: mapStop('pickup', payload.pickup),
    delivery: mapStop('delivery', payload.delivery),
    targetRate: usd(payload.targetRateUsd),
    maxRate: usd(payload.maxRateUsd),
    distanceMiles: payload.distanceMiles,
  };
}

export type ReconciliationRecommendation = 'none' | 'update_internal' | 'flag_conflict';

export interface ReconciliationResult {
  inSync: boolean;
  drift: FieldChange[];
  recommendation: ReconciliationRecommendation;
}

/** Load statuses at/after which a commercial change must not be silently applied. */
const COMMITTED_STATUSES = new Set([
  'reserved',
  'booked',
  'dispatched',
  'in_transit',
  'delivered',
  'closed',
]);

/**
 * Compare an internal load to the latest TMS truth and decide what to do (§45.6).
 * When the load is still uncommitted, TMS wins and we recommend updating the
 * mirror; once it is reserved/booked, a divergence is a CONFLICT for a human —
 * changing a committed load's weight or rate underneath a carrier is never
 * autonomous.
 */
export function reconcileTmsLoad(load: Load, incoming: NormalizedTmsLoad): ReconciliationResult {
  const drift: FieldChange[] = [];
  const compare = (field: string, previous: unknown, next: unknown): void => {
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      drift.push({ field, previous, next });
    }
  };

  compare('reference', load.reference, incoming.reference);
  compare('commodity', load.commodity, incoming.commodity);
  compare('weightLbs', load.weightLbs, incoming.weightLbs);
  compare('hazmat', load.hazmat, incoming.hazmat);
  compare('teamRequired', load.teamRequired, incoming.teamRequired);
  compare('targetRate', load.targetRate.cents, incoming.targetRate.cents);
  compare('maxRate', load.maxRate.cents, incoming.maxRate.cents);
  compare('pickup.windowStart', load.pickup.windowStart, incoming.pickup.windowStart);
  compare('pickup.windowEnd', load.pickup.windowEnd, incoming.pickup.windowEnd);
  compare('delivery.windowStart', load.delivery.windowStart, incoming.delivery.windowStart);
  compare('delivery.windowEnd', load.delivery.windowEnd, incoming.delivery.windowEnd);

  if (drift.length === 0) return { inSync: true, drift, recommendation: 'none' };
  return {
    inSync: false,
    drift,
    recommendation: COMMITTED_STATUSES.has(load.status) ? 'flag_conflict' : 'update_internal',
  };
}
