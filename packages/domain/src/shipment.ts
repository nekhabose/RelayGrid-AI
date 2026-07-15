import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';
import { StateMachine } from './state-machine';
import type { GeoPoint } from './primitives';

/**
 * Shipment tracking (spec §20 / plan Phase 2). Once a load is booked it becomes a
 * shipment that is tracked to delivery. The lifecycle is a deterministic state
 * machine (§20.2) — an LLM never advances a shipment; a domain service applies a
 * validated tracking event and the machine decides whether the transition is
 * legal. Tracking events (§20.3) are the immutable evidence trail behind every
 * status change and every exception.
 */

/** Shipment lifecycle statuses (spec §20.2). */
export const SHIPMENT_STATUSES = [
  'booked',
  'dispatched',
  'driver_assigned',
  'en_route_pickup',
  'arrived_pickup',
  'loading',
  'picked_up',
  'in_transit',
  'delayed',
  'arrived_delivery',
  'unloading',
  'delivered',
  'pod_received',
  'closed',
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

/**
 * Legal shipment transitions (spec §20.2). Progress is mostly linear, but a
 * shipment may enter `delayed` from any active in-motion state and recover back
 * to the flow, mirroring how tracking exceptions interleave with normal progress.
 * `closed` is terminal.
 */
export const shipmentStateMachine = new StateMachine<ShipmentStatus>({
  booked: ['dispatched', 'driver_assigned'],
  dispatched: ['driver_assigned', 'en_route_pickup', 'delayed'],
  driver_assigned: ['en_route_pickup', 'delayed'],
  en_route_pickup: ['arrived_pickup', 'delayed'],
  arrived_pickup: ['loading', 'delayed'],
  loading: ['picked_up', 'delayed'],
  picked_up: ['in_transit', 'delayed'],
  in_transit: ['arrived_delivery', 'delayed'],
  delayed: [
    'en_route_pickup',
    'arrived_pickup',
    'loading',
    'picked_up',
    'in_transit',
    'arrived_delivery',
  ],
  arrived_delivery: ['unloading', 'delayed'],
  unloading: ['delivered', 'delayed'],
  delivered: ['pod_received', 'closed'],
  pod_received: ['closed'],
  closed: [],
});

/** Tracking sources (spec §20.1). */
export const TRACKING_SOURCES = [
  'driver_gps',
  'mobile_link',
  'telematics',
  'eld',
  'tms',
  'visibility_platform',
  'sms',
  'voice_check_call',
  'email',
  'manual',
] as const;

export type TrackingSource = (typeof TRACKING_SOURCES)[number];

/** Tracking event types drive status changes and feed exception detection. */
export const TRACKING_EVENT_TYPES = [
  'location_update',
  'status_update',
  'check_call',
  'appointment_update',
  'document_received',
  'exception',
] as const;

export type TrackingEventType = (typeof TRACKING_EVENT_TYPES)[number];

/**
 * A single tracking event (spec §20.3). Every field the spec enumerates is
 * captured so the timeline is a complete, replayable audit trail. `evidence`
 * points at supporting artifacts (a recording, a screenshot, a document id);
 * `confidence` lets low-quality signals be flagged rather than trusted blindly.
 */
export interface TrackingEvent extends TenantOwned {
  id: string;
  tenantId: string;
  shipmentId: string;
  type: TrackingEventType;
  /** Status the event asserts, when it is a status/exception event. */
  assertedStatus: ShipmentStatus | null;
  occurredAt: string;
  source: TrackingSource;
  location: GeoPoint | null;
  locationName: string | null;
  accuracyMeters: number | null;
  actorType: 'user' | 'system' | 'agent' | 'driver';
  actorId: string;
  evidence: string | null;
  confidence: number;
  notes: string | null;
}

export interface Shipment extends TenantOwned {
  id: string;
  tenantId: string;
  loadId: string;
  bookingId: string;
  carrierId: string;
  status: ShipmentStatus;
  /** Most recent known position, updated by location events. */
  lastKnownLocation: GeoPoint | null;
  lastKnownLocationName: string | null;
  /** Estimated time of arrival at the next stop (ISO-8601), when known. */
  eta: string | null;
  /** True once any tracking source stops reporting past the reconfirm window. */
  trackingActive: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface NewShipmentInput {
  id: string;
  tenantId: string;
  loadId: string;
  bookingId: string;
  carrierId: string;
  now: string;
  eta?: string | null;
}

/** Create a shipment at `booked` — the handoff from booking to tracking (§19.1 step 14). */
export function createShipment(input: NewShipmentInput): Shipment {
  const issues: string[] = [];
  if (!input.loadId) issues.push('loadId is required');
  if (!input.bookingId) issues.push('bookingId is required');
  if (!input.carrierId) issues.push('carrierId is required');
  if (issues.length > 0) throw new ValidationError('Shipment failed validation', issues);
  return {
    id: input.id,
    tenantId: input.tenantId,
    loadId: input.loadId,
    bookingId: input.bookingId,
    carrierId: input.carrierId,
    status: 'booked',
    lastKnownLocation: null,
    lastKnownLocationName: null,
    eta: input.eta ?? null,
    trackingActive: true,
    createdAt: input.now,
    updatedAt: input.now,
    version: 1,
  };
}

export interface NewTrackingEventInput {
  id: string;
  tenantId: string;
  shipmentId: string;
  type: TrackingEventType;
  assertedStatus?: ShipmentStatus | null;
  occurredAt: string;
  source: TrackingSource;
  location?: GeoPoint | null;
  locationName?: string | null;
  accuracyMeters?: number | null;
  actorType?: TrackingEvent['actorType'];
  actorId: string;
  evidence?: string | null;
  confidence?: number;
  notes?: string | null;
}

export function createTrackingEvent(input: NewTrackingEventInput): TrackingEvent {
  if (input.confidence !== undefined && (input.confidence < 0 || input.confidence > 1)) {
    throw new ValidationError('confidence must be within [0, 1]');
  }
  return {
    id: input.id,
    tenantId: input.tenantId,
    shipmentId: input.shipmentId,
    type: input.type,
    assertedStatus: input.assertedStatus ?? null,
    occurredAt: input.occurredAt,
    source: input.source,
    location: input.location ?? null,
    locationName: input.locationName ?? null,
    accuracyMeters: input.accuracyMeters ?? null,
    actorType: input.actorType ?? 'system',
    actorId: input.actorId,
    evidence: input.evidence ?? null,
    confidence: input.confidence ?? 1,
    notes: input.notes ?? null,
  };
}

/**
 * Apply a tracking event to a shipment, returning the next shipment. A
 * status/exception event that asserts a new status must be a legal transition
 * (throws InvalidTransitionError otherwise); a location event with no asserted
 * status simply refreshes the last-known position. Pure — the service persists
 * the result under an optimistic version check.
 */
export function applyTrackingEvent(shipment: Shipment, event: TrackingEvent, now: string): Shipment {
  const next: Shipment = { ...shipment, updatedAt: now };

  if (event.location) {
    next.lastKnownLocation = event.location;
    next.lastKnownLocationName = event.locationName ?? shipment.lastKnownLocationName;
  }

  if (event.assertedStatus && event.assertedStatus !== shipment.status) {
    // Throws InvalidTransitionError on an illegal move — deterministic control.
    shipmentStateMachine.assertTransition(shipment.status, event.assertedStatus);
    next.status = event.assertedStatus;
  }

  next.version = shipment.version + 1;
  return next;
}

/** Statuses from which a proof-of-delivery document may still be recorded. */
export function canReceivePod(status: ShipmentStatus): boolean {
  return status === 'delivered';
}

/** True once the shipment reached a delivered/closed terminal-ish state. */
export function isComplete(status: ShipmentStatus): boolean {
  return status === 'delivered' || status === 'pod_received' || status === 'closed';
}
