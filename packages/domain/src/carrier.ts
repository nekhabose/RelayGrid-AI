import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';
import type { EquipmentType } from './primitives';
import { isEquipmentType, normalizeState } from './primitives';

/**
 * Carrier aggregate (spec §10.1–10.3): profile, equipment profile, operating
 * profile, and contacts. Phase 1 supports manual entry and CSV import; richer
 * driver/truck/trailer sub-entities and preference learning arrive in Phase 3.
 */

export type CarrierStatus = 'prospect' | 'active' | 'suspended' | 'blocked';

export interface CarrierContact {
  name: string;
  phone: string;
  email?: string;
  role: 'dispatch' | 'owner' | 'driver' | 'billing';
}

export interface Carrier extends TenantOwned {
  id: string;
  tenantId: string;
  legalName: string;
  mcNumber: string;
  dotNumber: string;
  status: CarrierStatus;
  /** Equipment profile (§10.2). */
  equipmentTypes: EquipmentType[];
  /** Operating profile (§10.3): states the carrier runs. */
  operatingStates: string[];
  fleetSize: number;
  contacts: CarrierContact[];
  /** Reliability signals used as soft-ranking inputs (§13.3). 0..1. */
  onTimePickupRate: number;
  onTimeDeliveryRate: number;
  acceptanceRate: number;
  /** 0..1 fraud/risk score; a hard-constraint gate above the tenant threshold. */
  riskScore: number;
  preferred: boolean;
  blocked: boolean;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface NewCarrierInput {
  id: string;
  tenantId: string;
  legalName: string;
  mcNumber: string;
  dotNumber?: string;
  equipmentTypes: string[];
  operatingStates: string[];
  fleetSize?: number;
  contacts?: CarrierContact[];
  onTimePickupRate?: number;
  onTimeDeliveryRate?: number;
  acceptanceRate?: number;
  riskScore?: number;
  preferred?: boolean;
  blocked?: boolean;
  createdBy: string;
  now: string;
}

function clamp01(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

export function validateCarrierInput(input: NewCarrierInput): string[] {
  const issues: string[] = [];
  if (!input.legalName.trim()) issues.push('legalName is required');
  if (!/^\d{4,8}$/.test(input.mcNumber.trim())) issues.push('mcNumber must be 4–8 digits');
  if (input.equipmentTypes.length === 0) issues.push('at least one equipment type is required');
  for (const eq of input.equipmentTypes) {
    if (!isEquipmentType(eq)) issues.push(`unknown equipment type: ${eq}`);
  }
  return issues;
}

export function createCarrier(input: NewCarrierInput): Carrier {
  const issues = validateCarrierInput(input);
  if (issues.length > 0) {
    throw new ValidationError('Carrier failed validation', issues);
  }
  return {
    id: input.id,
    tenantId: input.tenantId,
    legalName: input.legalName.trim(),
    mcNumber: input.mcNumber.trim(),
    dotNumber: (input.dotNumber ?? '').trim(),
    status: input.blocked ? 'blocked' : 'prospect',
    equipmentTypes: input.equipmentTypes.map((e) => e as EquipmentType),
    operatingStates: input.operatingStates.map(normalizeState),
    fleetSize: input.fleetSize ?? 1,
    contacts: input.contacts ?? [],
    onTimePickupRate: clamp01(input.onTimePickupRate ?? 0.9, 0.9),
    onTimeDeliveryRate: clamp01(input.onTimeDeliveryRate ?? 0.9, 0.9),
    acceptanceRate: clamp01(input.acceptanceRate ?? 0.5, 0.5),
    riskScore: clamp01(input.riskScore ?? 0.1, 0.1),
    preferred: input.preferred ?? false,
    blocked: input.blocked ?? false,
    createdBy: input.createdBy,
    createdAt: input.now,
    version: 1,
  };
}

export interface CsvRowError {
  row: number;
  issues: string[];
}

/**
 * Parse a CSV carrier import (§10.1 bulk entry). Expected header columns:
 * `legal_name, mc_number, dot_number, equipment, operating_states, fleet_size`.
 * `equipment` and `operating_states` are pipe-delimited. Returns per-row errors
 * rather than throwing so a partial import can proceed and report the rest.
 */
export function parseCarriersCsv(
  csv: string,
  meta: { tenantId: string; createdBy: string; now: string; nextId: () => string },
): { carriers: Carrier[]; errors: CsvRowError[] } {
  const lines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const carriers: Carrier[] = [];
  const errors: CsvRowError[] = [];
  if (lines.length < 2) return { carriers, errors };

  const header = lines[0]!.split(',').map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const idx = {
    legalName: col('legal_name'),
    mc: col('mc_number'),
    dot: col('dot_number'),
    equipment: col('equipment'),
    states: col('operating_states'),
    fleet: col('fleet_size'),
  };

  for (let i = 1; i < lines.length; i += 1) {
    const cells = lines[i]!.split(',').map((c) => c.trim());
    const get = (n: number): string => (n >= 0 ? (cells[n] ?? '') : '');
    try {
      const carrier = createCarrier({
        id: meta.nextId(),
        tenantId: meta.tenantId,
        legalName: get(idx.legalName),
        mcNumber: get(idx.mc),
        dotNumber: get(idx.dot),
        equipmentTypes: get(idx.equipment).split('|').map((s) => s.trim()).filter(Boolean),
        operatingStates: get(idx.states).split('|').map((s) => s.trim()).filter(Boolean),
        fleetSize: Number(get(idx.fleet)) || 1,
        createdBy: meta.createdBy,
        now: meta.now,
      });
      carriers.push(carrier);
    } catch (err) {
      const issues =
        err instanceof ValidationError && Array.isArray(err.details)
          ? (err.details as string[])
          : [err instanceof Error ? err.message : 'invalid row'];
      errors.push({ row: i + 1, issues });
    }
  }
  return { carriers, errors };
}
