import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';
import { StateMachine } from './state-machine';
import type { GeoPoint } from './primitives';
import { normalizeState } from './primitives';

/**
 * Driver profile (spec §10.4 / plan Phase 3 Epic 3.1). Part of full carrier
 * onboarding on the dispatcher side: a driver belongs to a carrier and carries
 * the safety-critical facts an autonomous assignment must respect — license
 * verification, tracking consent, hours-of-service, and home-time. Assignment
 * eligibility is DETERMINISTIC (`assessDriverAssignment`): an agent may never
 * assign a driver the policy would reject (§26.7).
 */

export const DRIVER_STATUSES = ['active', 'inactive', 'suspended'] as const;
export type DriverStatus = (typeof DRIVER_STATUSES)[number];

export function isDriverStatus(value: string): value is DriverStatus {
  return (DRIVER_STATUSES as readonly string[]).includes(value);
}

/** Legal driver lifecycle transitions. */
export const driverStateMachine = new StateMachine<DriverStatus>({
  active: ['inactive', 'suspended'],
  inactive: ['active', 'suspended'],
  suspended: ['active', 'inactive'],
});

/** License verification status (§10.4). */
export const LICENSE_VERIFICATION_STATUSES = ['unverified', 'pending', 'verified', 'failed'] as const;
export type LicenseVerificationStatus = (typeof LICENSE_VERIFICATION_STATUSES)[number];

export interface Driver extends TenantOwned {
  id: string;
  tenantId: string;
  carrierId: string;
  name: string;
  phone: string;
  email: string | null;
  licenseState: string;
  licenseVerificationStatus: LicenseVerificationStatus;
  assignedTruckId: string | null;
  assignedTrailerId: string | null;
  currentLocation: GeoPoint | null;
  availableFrom: string | null;
  /** Remaining on-duty driving hours (§10.4 HOS availability). */
  hoursOfServiceRemaining: number;
  homeTimeDeadline: string | null;
  preferredDestinationState: string | null;
  communicationLanguage: string;
  /** Tracking consent (§10.4): required before autonomous location tracking. */
  trackingConsent: boolean;
  status: DriverStatus;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface NewDriverInput {
  id: string;
  tenantId: string;
  carrierId: string;
  name: string;
  phone: string;
  email?: string | null;
  licenseState: string;
  licenseVerificationStatus?: LicenseVerificationStatus;
  assignedTruckId?: string | null;
  assignedTrailerId?: string | null;
  currentLocation?: GeoPoint | null;
  availableFrom?: string | null;
  hoursOfServiceRemaining?: number;
  homeTimeDeadline?: string | null;
  preferredDestinationState?: string | null;
  communicationLanguage?: string;
  trackingConsent?: boolean;
  createdBy: string;
  now: string;
}

export function validateDriverInput(input: NewDriverInput): string[] {
  const issues: string[] = [];
  if (!input.name.trim()) issues.push('name is required');
  if (!input.phone.trim()) issues.push('phone is required');
  if (!input.carrierId.trim()) issues.push('carrierId is required');
  if (!input.licenseState.trim()) issues.push('licenseState is required');
  if (
    input.hoursOfServiceRemaining !== undefined &&
    (!Number.isFinite(input.hoursOfServiceRemaining) || input.hoursOfServiceRemaining < 0)
  ) {
    issues.push('hoursOfServiceRemaining must be a non-negative number');
  }
  return issues;
}

export function createDriver(input: NewDriverInput): Driver {
  const issues = validateDriverInput(input);
  if (issues.length > 0) throw new ValidationError('Driver failed validation', issues);
  return {
    id: input.id,
    tenantId: input.tenantId,
    carrierId: input.carrierId,
    name: input.name.trim(),
    phone: input.phone.trim(),
    email: input.email?.trim() || null,
    licenseState: normalizeState(input.licenseState),
    licenseVerificationStatus: input.licenseVerificationStatus ?? 'unverified',
    assignedTruckId: input.assignedTruckId ?? null,
    assignedTrailerId: input.assignedTrailerId ?? null,
    currentLocation: input.currentLocation ?? null,
    availableFrom: input.availableFrom ?? null,
    hoursOfServiceRemaining: input.hoursOfServiceRemaining ?? 11,
    homeTimeDeadline: input.homeTimeDeadline ?? null,
    preferredDestinationState: input.preferredDestinationState
      ? normalizeState(input.preferredDestinationState)
      : null,
    communicationLanguage: input.communicationLanguage?.trim() || 'en',
    trackingConsent: input.trackingConsent ?? false,
    status: 'active',
    createdBy: input.createdBy,
    createdAt: input.now,
    version: 1,
  };
}

/** Attach a truck/trailer to a driver (§10.4 assigned equipment). Pure. */
export function assignEquipment(
  driver: Driver,
  equipment: { truckId?: string | null; trailerId?: string | null },
): Driver {
  return {
    ...driver,
    assignedTruckId: equipment.truckId ?? driver.assignedTruckId,
    assignedTrailerId: equipment.trailerId ?? driver.assignedTrailerId,
    version: driver.version + 1,
  };
}

/** Update live HOS + location from a check-in (§10.4). Pure. */
export function recordDriverCheckIn(
  driver: Driver,
  update: { location?: GeoPoint; hoursOfServiceRemaining?: number; availableFrom?: string },
): Driver {
  return {
    ...driver,
    currentLocation: update.location ?? driver.currentLocation,
    hoursOfServiceRemaining: update.hoursOfServiceRemaining ?? driver.hoursOfServiceRemaining,
    availableFrom: update.availableFrom ?? driver.availableFrom,
    version: driver.version + 1,
  };
}

export interface DriverAssignmentContext {
  /** The carrier the booking/load belongs to. */
  carrierId: string;
  /** Estimated total trip hours (deadhead + linehaul). */
  tripHoursEstimate?: number;
  /** Delivery window end (ms) — must fall before the driver's home-time. */
  deliveryMs?: number;
}

export interface DriverAssignmentAssessment {
  eligible: boolean;
  issues: string[];
}

/**
 * Deterministically assess whether a driver may be assigned (§10.4). Any issue
 * makes the assignment ineligible for autonomy; the service routes those to a
 * human review rather than assigning. Never let a model override these gates.
 */
export function assessDriverAssignment(
  driver: Driver,
  ctx: DriverAssignmentContext,
): DriverAssignmentAssessment {
  const issues: string[] = [];
  if (driver.carrierId !== ctx.carrierId) issues.push('driver belongs to a different carrier');
  if (driver.status !== 'active') issues.push(`driver is ${driver.status}`);
  if (!driver.trackingConsent) issues.push('driver has not granted tracking consent');
  if (driver.licenseVerificationStatus !== 'verified') issues.push('driver license is not verified');
  if (
    ctx.tripHoursEstimate !== undefined &&
    ctx.tripHoursEstimate > driver.hoursOfServiceRemaining
  ) {
    issues.push('insufficient hours-of-service for the trip');
  }
  if (
    ctx.deliveryMs !== undefined &&
    driver.homeTimeDeadline !== null &&
    ctx.deliveryMs > Date.parse(driver.homeTimeDeadline)
  ) {
    issues.push('trip would violate the driver home-time deadline');
  }
  return { eligible: issues.length === 0, issues };
}
