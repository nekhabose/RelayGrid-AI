import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';
import type { EquipmentType, GeoPoint, Money } from './primitives';
import { haversineMiles, isEquipmentType, normalizeState } from './primitives';
import type { LoadStatus } from './load-status';

/**
 * Load aggregate (spec §11). The transactional record of a shipment to cover.
 * Construction validates every §11.3 rule; the LLM never produces or mutates
 * these fields directly — a service applies validated revisions and records a
 * version each time (§11.5).
 */

export type LoadSource = 'manual' | 'internal_api' | 'csv' | 'tms' | 'webhook' | 'edi' | 'load_board';

export interface LoadStop {
  kind: 'pickup' | 'delivery';
  city: string;
  state: string;
  location: GeoPoint;
  /** Appointment window (ISO-8601). windowStart <= windowEnd. */
  windowStart: string;
  windowEnd: string;
}

export interface Load extends TenantOwned {
  id: string;
  tenantId: string;
  reference: string;
  status: LoadStatus;
  source: LoadSource;
  equipment: EquipmentType;
  commodity: string;
  weightLbs: number;
  hazmat: boolean;
  teamRequired: boolean;
  pickup: LoadStop;
  delivery: LoadStop;
  /** Loaded miles pickup→delivery. Derived if not supplied. */
  distanceMiles: number;
  /** Broker's target buy rate and the maximum they are authorized to pay. */
  targetRate: Money;
  maxRate: Money;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface NewLoadInput {
  id: string;
  tenantId: string;
  reference: string;
  source: LoadSource;
  equipment: string;
  commodity: string;
  weightLbs: number;
  hazmat?: boolean;
  teamRequired?: boolean;
  pickup: LoadStop;
  delivery: LoadStop;
  distanceMiles?: number;
  targetRate: Money;
  maxRate: Money;
  createdBy: string;
  now: string;
}

/** Structured validation issues (spec §11.3) — surfaced to the API as 400s. */
export function validateLoadInput(input: NewLoadInput): string[] {
  const issues: string[] = [];
  if (!input.reference.trim()) issues.push('reference is required');
  if (!isEquipmentType(input.equipment)) issues.push(`unknown equipment type: ${input.equipment}`);
  if (!input.commodity.trim()) issues.push('commodity is required');
  if (!(input.weightLbs > 0)) issues.push('weightLbs must be positive');
  if (input.weightLbs > 80_000) issues.push('weightLbs exceeds legal gross limit (80,000)');
  for (const [name, stop] of [
    ['pickup', input.pickup],
    ['delivery', input.delivery],
  ] as const) {
    if (!stop.city.trim() || !stop.state.trim()) issues.push(`${name} requires city and state`);
    if (Date.parse(stop.windowStart) > Date.parse(stop.windowEnd)) {
      issues.push(`${name} window start must not be after its end`);
    }
  }
  if (Date.parse(input.delivery.windowEnd) < Date.parse(input.pickup.windowStart)) {
    issues.push('delivery window ends before pickup window starts');
  }
  if (input.targetRate.cents <= 0) issues.push('targetRate must be positive');
  if (input.maxRate.cents < input.targetRate.cents) {
    issues.push('maxRate must be greater than or equal to targetRate');
  }
  return issues;
}

export function createLoad(input: NewLoadInput): Load {
  const issues = validateLoadInput(input);
  if (issues.length > 0) {
    throw new ValidationError('Load failed validation', issues);
  }
  const distanceMiles =
    input.distanceMiles ?? Math.round(haversineMiles(input.pickup.location, input.delivery.location));
  return {
    id: input.id,
    tenantId: input.tenantId,
    reference: input.reference.trim(),
    status: 'draft',
    source: input.source,
    equipment: input.equipment as EquipmentType,
    commodity: input.commodity.trim(),
    weightLbs: input.weightLbs,
    hazmat: input.hazmat ?? false,
    teamRequired: input.teamRequired ?? false,
    pickup: { ...input.pickup, state: normalizeState(input.pickup.state) },
    delivery: { ...input.delivery, state: normalizeState(input.delivery.state) },
    distanceMiles,
    targetRate: input.targetRate,
    maxRate: input.maxRate,
    createdBy: input.createdBy,
    createdAt: input.now,
    updatedAt: input.now,
    version: 1,
  };
}

/** A single field-level change captured in a load revision (spec §11.5). */
export interface FieldChange {
  field: string;
  previous: unknown;
  next: unknown;
}

/** An immutable version record for the load audit trail (spec §11.5). */
export interface LoadRevision {
  loadId: string;
  version: number;
  author: string;
  source: LoadSource;
  reason: string;
  changes: FieldChange[];
  at: string;
}

/** Fields a broker may revise post-creation without a full re-create. */
export type RevisableLoadFields = Partial<
  Pick<Load, 'commodity' | 'weightLbs' | 'hazmat' | 'teamRequired' | 'targetRate' | 'maxRate'>
>;

/**
 * Apply a revision, returning the new load and the version record describing
 * exactly what changed (§11.5: new version, author, source, changed fields with
 * prev/new values, reason). Returns `null` changes when nothing actually changed.
 */
export function reviseLoad(
  load: Load,
  patch: RevisableLoadFields,
  meta: { author: string; source: LoadSource; reason: string; now: string },
): { load: Load; revision: LoadRevision | null } {
  const changes: FieldChange[] = [];
  const next: Load = { ...load };

  const consider = <K extends keyof RevisableLoadFields>(field: K): void => {
    if (patch[field] === undefined) return;
    const prev = load[field as keyof Load];
    const value = patch[field];
    if (JSON.stringify(prev) === JSON.stringify(value)) return;
    changes.push({ field: String(field), previous: prev, next: value });
    (next as unknown as Record<string, unknown>)[field as string] = value;
  };

  consider('commodity');
  consider('weightLbs');
  consider('hazmat');
  consider('teamRequired');
  consider('targetRate');
  consider('maxRate');

  if (changes.length === 0) {
    return { load, revision: null };
  }
  if (next.maxRate.cents < next.targetRate.cents) {
    throw new ValidationError('Revision would make maxRate less than targetRate');
  }

  next.version = load.version + 1;
  next.updatedAt = meta.now;
  return {
    load: next,
    revision: {
      loadId: load.id,
      version: next.version,
      author: meta.author,
      source: meta.source,
      reason: meta.reason,
      changes,
      at: meta.now,
    },
  };
}
