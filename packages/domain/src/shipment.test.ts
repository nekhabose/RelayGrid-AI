import { describe, it, expect } from 'vitest';
import { InvalidTransitionError, ValidationError } from '@relaygrid/contracts';
import {
  applyTrackingEvent,
  canReceivePod,
  createShipment,
  createTrackingEvent,
  isComplete,
  shipmentStateMachine,
  type Shipment,
} from './shipment';

const NOW = '2026-07-15T09:00:00.000Z';

function shipment(overrides: Partial<Shipment> = {}): Shipment {
  return {
    ...createShipment({
      id: 's1',
      tenantId: 't1',
      loadId: 'l1',
      bookingId: 'b1',
      carrierId: 'c1',
      now: NOW,
    }),
    ...overrides,
  };
}

function event(overrides: Partial<Parameters<typeof createTrackingEvent>[0]> = {}) {
  return createTrackingEvent({
    id: 'e1',
    tenantId: 't1',
    shipmentId: 's1',
    type: 'status_update',
    occurredAt: NOW,
    source: 'driver_gps',
    actorId: 'driver-1',
    ...overrides,
  });
}

describe('shipment domain (§20)', () => {
  it('creates a shipment at booked with tracking active', () => {
    const s = shipment();
    expect(s.status).toBe('booked');
    expect(s.trackingActive).toBe(true);
    expect(s.version).toBe(1);
  });

  it('rejects a shipment missing its booking linkage', () => {
    expect(() =>
      createShipment({ id: 's', tenantId: 't', loadId: 'l', bookingId: '', carrierId: 'c', now: NOW }),
    ).toThrow(ValidationError);
  });

  it('allows the full happy-path lifecycle booked → closed', () => {
    const path = [
      'dispatched',
      'en_route_pickup',
      'arrived_pickup',
      'loading',
      'picked_up',
      'in_transit',
      'arrived_delivery',
      'unloading',
      'delivered',
      'pod_received',
      'closed',
    ] as const;
    let from: (typeof path)[number] | 'booked' = 'booked';
    for (const to of path) {
      expect(shipmentStateMachine.canTransition(from, to)).toBe(true);
      from = to;
    }
  });

  it('rejects an illegal shipment transition', () => {
    const s = shipment({ status: 'booked' });
    const bad = event({ type: 'status_update', assertedStatus: 'delivered' });
    expect(() => applyTrackingEvent(s, bad, NOW)).toThrow(InvalidTransitionError);
  });

  it('a location update refreshes last-known position without changing status', () => {
    const s = shipment({ status: 'in_transit' });
    const loc = event({ type: 'location_update', location: { lat: 39.1, lng: -94.6 }, locationName: 'Kansas City, MO' });
    const next = applyTrackingEvent(s, loc, NOW);
    expect(next.status).toBe('in_transit');
    expect(next.lastKnownLocation).toEqual({ lat: 39.1, lng: -94.6 });
    expect(next.lastKnownLocationName).toBe('Kansas City, MO');
    expect(next.version).toBe(s.version + 1);
  });

  it('a legal status event advances the shipment and bumps the version', () => {
    const s = shipment({ status: 'booked' });
    const next = applyTrackingEvent(s, event({ assertedStatus: 'dispatched' }), NOW);
    expect(next.status).toBe('dispatched');
    expect(next.version).toBe(2);
  });

  it('can recover from delayed back into the normal flow', () => {
    expect(shipmentStateMachine.canTransition('in_transit', 'delayed')).toBe(true);
    expect(shipmentStateMachine.canTransition('delayed', 'in_transit')).toBe(true);
    expect(shipmentStateMachine.canTransition('delayed', 'arrived_delivery')).toBe(true);
  });

  it('rejects a tracking event with out-of-range confidence', () => {
    expect(() => event({ confidence: 1.5 })).toThrow(ValidationError);
  });

  it('PoD is only receivable once delivered; completeness helper agrees', () => {
    expect(canReceivePod('delivered')).toBe(true);
    expect(canReceivePod('in_transit')).toBe(false);
    expect(isComplete('delivered')).toBe(true);
    expect(isComplete('closed')).toBe(true);
    expect(isComplete('in_transit')).toBe(false);
  });
});
