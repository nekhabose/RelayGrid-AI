import type { TenantOwned } from '@relaygrid/contracts';
import { ConflictError } from '@relaygrid/contracts';

/**
 * Tracking exception detection (spec §20.4) and response (§20.5). Detection is
 * DETERMINISTIC — the same signal-driven design as the human-in-the-loop
 * escalation triggers (§24.1). An exception is derived from measurable signals
 * (schedules, last contact, movement, deviation), never inferred by a model, so a
 * late pickup or an unreachable driver always routes to the right response.
 */

export const EXCEPTION_TYPES = [
  'late_departure',
  'missed_pickup',
  'missed_delivery',
  'driver_unreachable',
  'truck_not_moving',
  'route_deviation',
  'gps_mismatch',
  'tracking_disabled',
  'temperature_violation',
  'facility_delay',
  'equipment_breakdown',
  'accident',
  'cargo_issue',
  'rejected_load',
  'unauthorized_rebrokering_suspicion',
] as const;

export type ExceptionType = (typeof EXCEPTION_TYPES)[number];

export type ExceptionSeverity = 'info' | 'warning' | 'critical';

/** Response actions the exception workflow can take (spec §20.5). */
export const EXCEPTION_ACTIONS = [
  'automated_reminder',
  'driver_call',
  'dispatcher_call',
  'broker_alert',
  'customer_alert',
  'supervisor_escalation',
  'appointment_reschedule',
  'case_creation',
  'recover_workflow',
] as const;

export type ExceptionAction = (typeof EXCEPTION_ACTIONS)[number];

/** Measurable inputs to exception detection. All times are epoch milliseconds. */
export interface TrackingSignals {
  nowMs: number;
  // Schedule adherence.
  scheduledPickupMs?: number;
  scheduledDeliveryMs?: number;
  arrivedPickup?: boolean;
  pickedUp?: boolean;
  arrivedDelivery?: boolean;
  dispatched?: boolean;
  inTransit?: boolean;
  /** Grace period past a scheduled window before it counts as late/missed. */
  scheduleGraceMs?: number;
  // Reachability & movement.
  lastContactMs?: number;
  driverUnreachableThresholdMs?: number;
  lastMovementMs?: number;
  stationaryThresholdMs?: number;
  // Position quality.
  routeDeviationMiles?: number;
  routeDeviationThresholdMiles?: number;
  gpsMismatchMiles?: number;
  gpsMismatchThresholdMiles?: number;
  trackingDisabled?: boolean;
  // Cargo / equipment / safety.
  temperatureC?: number;
  minTemperatureC?: number;
  maxTemperatureC?: number;
  facilityDelayMs?: number;
  facilityDelayThresholdMs?: number;
  equipmentBreakdown?: boolean;
  accident?: boolean;
  cargoIssue?: boolean;
  rejectedLoad?: boolean;
  rebrokeringSuspected?: boolean;
}

export interface ExceptionFinding {
  type: ExceptionType;
  severity: ExceptionSeverity;
  reason: string;
}

const DEFAULT_GRACE_MS = 30 * 60 * 1000;
const DEFAULT_UNREACHABLE_MS = 2 * 60 * 60 * 1000;
const DEFAULT_STATIONARY_MS = 90 * 60 * 1000;
const DEFAULT_ROUTE_DEVIATION_MI = 50;
const DEFAULT_GPS_MISMATCH_MI = 25;
const DEFAULT_FACILITY_DELAY_MS = 2 * 60 * 60 * 1000;

/**
 * Detect every tracking exception the signals fire, highest-severity first. An
 * empty array means the shipment is progressing normally. Pure and exhaustively
 * unit-tested — this is the safety net that turns silent trouble into action.
 */
export function detectTrackingExceptions(s: TrackingSignals): ExceptionFinding[] {
  const out: ExceptionFinding[] = [];
  const grace = s.scheduleGraceMs ?? DEFAULT_GRACE_MS;

  // --- Critical safety/fraud signals first ---
  if (s.accident) out.push({ type: 'accident', severity: 'critical', reason: 'accident reported' });
  if (s.equipmentBreakdown)
    out.push({ type: 'equipment_breakdown', severity: 'critical', reason: 'equipment breakdown reported' });
  if (s.cargoIssue) out.push({ type: 'cargo_issue', severity: 'critical', reason: 'cargo issue reported' });
  if (s.rejectedLoad)
    out.push({ type: 'rejected_load', severity: 'critical', reason: 'load rejected at facility' });
  if (s.rebrokeringSuspected)
    out.push({
      type: 'unauthorized_rebrokering_suspicion',
      severity: 'critical',
      reason: 'signals suggest unauthorized re-brokering',
    });
  if (
    s.temperatureC !== undefined &&
    ((s.minTemperatureC !== undefined && s.temperatureC < s.minTemperatureC) ||
      (s.maxTemperatureC !== undefined && s.temperatureC > s.maxTemperatureC))
  ) {
    out.push({
      type: 'temperature_violation',
      severity: 'critical',
      reason: `reefer temperature ${s.temperatureC}°C outside allowed range`,
    });
  }

  // --- Schedule adherence ---
  if (
    s.scheduledPickupMs !== undefined &&
    s.nowMs > s.scheduledPickupMs + grace &&
    !s.arrivedPickup &&
    !s.pickedUp
  ) {
    // A missed pickup is the harder failure; a late departure is the softer one.
    if (s.dispatched === false) {
      out.push({ type: 'late_departure', severity: 'warning', reason: 'not dispatched before pickup window' });
    }
    out.push({ type: 'missed_pickup', severity: 'critical', reason: 'past pickup window without arrival' });
  } else if (
    s.scheduledPickupMs !== undefined &&
    s.nowMs > s.scheduledPickupMs &&
    s.dispatched === false &&
    !s.pickedUp
  ) {
    out.push({ type: 'late_departure', severity: 'warning', reason: 'not dispatched by pickup time' });
  }

  if (
    s.scheduledDeliveryMs !== undefined &&
    s.nowMs > s.scheduledDeliveryMs + grace &&
    !s.arrivedDelivery
  ) {
    out.push({ type: 'missed_delivery', severity: 'critical', reason: 'past delivery window without arrival' });
  }

  // --- Reachability & movement ---
  if (
    s.lastContactMs !== undefined &&
    s.nowMs - s.lastContactMs > (s.driverUnreachableThresholdMs ?? DEFAULT_UNREACHABLE_MS)
  ) {
    out.push({ type: 'driver_unreachable', severity: 'warning', reason: 'no driver contact within threshold' });
  }
  if (
    s.inTransit &&
    s.lastMovementMs !== undefined &&
    s.nowMs - s.lastMovementMs > (s.stationaryThresholdMs ?? DEFAULT_STATIONARY_MS)
  ) {
    out.push({ type: 'truck_not_moving', severity: 'warning', reason: 'no movement while in transit' });
  }

  // --- Position quality ---
  if (
    s.routeDeviationMiles !== undefined &&
    s.routeDeviationMiles > (s.routeDeviationThresholdMiles ?? DEFAULT_ROUTE_DEVIATION_MI)
  ) {
    out.push({ type: 'route_deviation', severity: 'warning', reason: 'off expected route beyond threshold' });
  }
  if (
    s.gpsMismatchMiles !== undefined &&
    s.gpsMismatchMiles > (s.gpsMismatchThresholdMiles ?? DEFAULT_GPS_MISMATCH_MI)
  ) {
    out.push({ type: 'gps_mismatch', severity: 'warning', reason: 'GPS position disagrees with check-call' });
  }
  if (s.trackingDisabled)
    out.push({ type: 'tracking_disabled', severity: 'warning', reason: 'tracking source went dark' });

  // --- Facility ---
  if (
    s.facilityDelayMs !== undefined &&
    s.facilityDelayMs > (s.facilityDelayThresholdMs ?? DEFAULT_FACILITY_DELAY_MS)
  ) {
    out.push({ type: 'facility_delay', severity: 'info', reason: 'dwell at facility beyond threshold' });
  }

  const rank: Record<ExceptionSeverity, number> = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

/**
 * Map an exception type to the ordered response actions the tracking-exception
 * workflow should take (spec §20.5). Deterministic policy: the workflow executes
 * these in order, escalating to a human when the softer actions are exhausted.
 */
export function planExceptionResponse(type: ExceptionType): ExceptionAction[] {
  switch (type) {
    case 'late_departure':
      return ['automated_reminder', 'driver_call', 'dispatcher_call'];
    case 'missed_pickup':
      return ['driver_call', 'dispatcher_call', 'appointment_reschedule', 'broker_alert', 'case_creation'];
    case 'missed_delivery':
      return ['driver_call', 'dispatcher_call', 'appointment_reschedule', 'broker_alert', 'customer_alert', 'case_creation'];
    case 'driver_unreachable':
      return ['automated_reminder', 'driver_call', 'dispatcher_call', 'broker_alert'];
    case 'truck_not_moving':
      return ['driver_call', 'dispatcher_call', 'broker_alert'];
    case 'route_deviation':
    case 'gps_mismatch':
      return ['driver_call', 'dispatcher_call', 'case_creation'];
    case 'tracking_disabled':
      return ['automated_reminder', 'driver_call', 'dispatcher_call'];
    case 'temperature_violation':
      return ['driver_call', 'dispatcher_call', 'broker_alert', 'customer_alert', 'supervisor_escalation', 'case_creation'];
    case 'facility_delay':
      return ['dispatcher_call', 'appointment_reschedule', 'broker_alert'];
    case 'equipment_breakdown':
      return ['driver_call', 'dispatcher_call', 'broker_alert', 'recover_workflow', 'case_creation'];
    case 'accident':
      return ['driver_call', 'dispatcher_call', 'broker_alert', 'supervisor_escalation', 'case_creation'];
    case 'cargo_issue':
      return ['driver_call', 'dispatcher_call', 'broker_alert', 'customer_alert', 'case_creation'];
    case 'rejected_load':
      return ['dispatcher_call', 'broker_alert', 'recover_workflow', 'case_creation'];
    case 'unauthorized_rebrokering_suspicion':
      return ['broker_alert', 'supervisor_escalation', 'case_creation'];
  }
}

export const EXCEPTION_CASE_STATUSES = ['open', 'acknowledged', 'resolved', 'escalated'] as const;
export type ExceptionCaseStatus = (typeof EXCEPTION_CASE_STATUSES)[number];

/**
 * A tracking-exception case (spec §20.5 case creation, §23.5 review-case shape).
 * Versioned for optimistic locking so two operators can never resolve the same
 * case concurrently — the same guard the approval queue uses.
 */
export interface ExceptionCase extends TenantOwned {
  id: string;
  tenantId: string;
  shipmentId: string;
  loadId: string;
  type: ExceptionType;
  severity: ExceptionSeverity;
  status: ExceptionCaseStatus;
  reason: string;
  recommendedActions: ExceptionAction[];
  detectedAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolution: string | null;
  version: number;
}

export interface NewExceptionCaseInput {
  id: string;
  tenantId: string;
  shipmentId: string;
  loadId: string;
  finding: ExceptionFinding;
  now: string;
}

export function createExceptionCase(input: NewExceptionCaseInput): ExceptionCase {
  return {
    id: input.id,
    tenantId: input.tenantId,
    shipmentId: input.shipmentId,
    loadId: input.loadId,
    type: input.finding.type,
    severity: input.finding.severity,
    status: 'open',
    reason: input.finding.reason,
    recommendedActions: planExceptionResponse(input.finding.type),
    detectedAt: input.now,
    resolvedAt: null,
    resolvedBy: null,
    resolution: null,
    version: 1,
  };
}

export interface ResolveCaseInput {
  status: Extract<ExceptionCaseStatus, 'acknowledged' | 'resolved' | 'escalated'>;
  by: string;
  now: string;
  resolution?: string;
}

/**
 * Advance a case (acknowledge / resolve / escalate). Re-resolving a non-open case
 * with a terminal status conflicts (→409) so a decision can never be overwritten.
 */
export function resolveExceptionCase(c: ExceptionCase, input: ResolveCaseInput): ExceptionCase {
  if (c.status === 'resolved' || c.status === 'escalated') {
    throw new ConflictError(`exception case ${c.id} is already ${c.status}`);
  }
  const terminal = input.status === 'resolved' || input.status === 'escalated';
  return {
    ...c,
    status: input.status,
    resolvedAt: terminal ? input.now : c.resolvedAt,
    resolvedBy: terminal ? input.by : c.resolvedBy,
    resolution: input.resolution ?? c.resolution,
    version: c.version + 1,
  };
}
