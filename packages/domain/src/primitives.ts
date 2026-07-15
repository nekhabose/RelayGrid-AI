/**
 * Shared value objects for the freight domain (Phase 1). Money is represented as
 * integer cents to avoid floating-point rounding on transactional amounts; all
 * geospatial math is pure so the matching engine is unit-testable without a
 * database (PostGIS is used for the same computation at production scale).
 */

export type Currency = 'USD';

export interface Money {
  cents: number;
  currency: Currency;
}

export function usd(dollars: number): Money {
  return { cents: Math.round(dollars * 100), currency: 'USD' };
}

export function cents(value: number): Money {
  if (!Number.isInteger(value)) {
    throw new Error('Money.cents must be an integer number of cents');
  }
  return { cents: value, currency: 'USD' };
}

export function formatMoney(m: Money): string {
  return `$${(m.cents / 100).toFixed(2)}`;
}

/** Freight equipment types (spec §11.2, §12.2). */
export const EQUIPMENT_TYPES = [
  'dry_van',
  'reefer',
  'flatbed',
  'step_deck',
  'power_only',
  'box_truck',
  'tanker',
] as const;

export type EquipmentType = (typeof EQUIPMENT_TYPES)[number];

export function isEquipmentType(value: string): value is EquipmentType {
  return (EQUIPMENT_TYPES as readonly string[]).includes(value);
}

export interface GeoPoint {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_MILES = 3958.8;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle distance in miles (Haversine). Deterministic and dependency-free
 * so feasibility/deadhead calculations run in-process well within the §13.5 SLOs
 * and are exhaustively unit-testable.
 */
export function haversineMiles(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** US two-letter state codes carried on stops and operating profiles. */
export function normalizeState(state: string): string {
  return state.trim().toUpperCase();
}
