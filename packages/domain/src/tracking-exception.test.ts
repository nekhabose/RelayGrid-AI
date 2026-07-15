import { describe, it, expect } from 'vitest';
import { ConflictError } from '@relaygrid/contracts';
import {
  createExceptionCase,
  detectTrackingExceptions,
  planExceptionResponse,
  resolveExceptionCase,
  type ExceptionCase,
} from './tracking-exception';

const NOW = Date.parse('2026-07-15T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

describe('tracking exception detection (§20.4)', () => {
  it('returns no exceptions for a healthy in-transit shipment', () => {
    const findings = detectTrackingExceptions({
      nowMs: NOW,
      inTransit: true,
      lastContactMs: NOW - 10 * 60 * 1000,
      lastMovementMs: NOW - 5 * 60 * 1000,
      scheduledDeliveryMs: NOW + 4 * HOUR,
    });
    expect(findings).toHaveLength(0);
  });

  it('detects a missed pickup past the window', () => {
    const findings = detectTrackingExceptions({
      nowMs: NOW,
      scheduledPickupMs: NOW - 2 * HOUR,
      arrivedPickup: false,
    });
    expect(findings.map((f) => f.type)).toContain('missed_pickup');
    expect(findings[0]?.severity).toBe('critical');
  });

  it('detects a late departure when not dispatched by pickup time', () => {
    const findings = detectTrackingExceptions({
      nowMs: NOW,
      scheduledPickupMs: NOW - 10 * 60 * 1000,
      dispatched: false,
    });
    expect(findings.map((f) => f.type)).toContain('late_departure');
  });

  it('detects a missed delivery past the window', () => {
    const findings = detectTrackingExceptions({
      nowMs: NOW,
      scheduledDeliveryMs: NOW - 2 * HOUR,
      arrivedDelivery: false,
    });
    expect(findings.map((f) => f.type)).toContain('missed_delivery');
  });

  it('detects an unreachable driver and a stationary truck', () => {
    const findings = detectTrackingExceptions({
      nowMs: NOW,
      inTransit: true,
      lastContactMs: NOW - 3 * HOUR,
      lastMovementMs: NOW - 2 * HOUR,
    });
    const types = findings.map((f) => f.type);
    expect(types).toContain('driver_unreachable');
    expect(types).toContain('truck_not_moving');
  });

  it('detects route deviation, gps mismatch, and disabled tracking', () => {
    const findings = detectTrackingExceptions({
      nowMs: NOW,
      routeDeviationMiles: 120,
      gpsMismatchMiles: 40,
      trackingDisabled: true,
    });
    const types = findings.map((f) => f.type);
    expect(types).toEqual(expect.arrayContaining(['route_deviation', 'gps_mismatch', 'tracking_disabled']));
  });

  it('detects a reefer temperature violation as critical', () => {
    const findings = detectTrackingExceptions({
      nowMs: NOW,
      temperatureC: 12,
      minTemperatureC: -2,
      maxTemperatureC: 4,
    });
    const temp = findings.find((f) => f.type === 'temperature_violation');
    expect(temp?.severity).toBe('critical');
  });

  it('surfaces safety/fraud signals and sorts critical-first', () => {
    const findings = detectTrackingExceptions({
      nowMs: NOW,
      accident: true,
      facilityDelayMs: 3 * HOUR,
      rebrokeringSuspected: true,
    });
    expect(findings[0]?.severity).toBe('critical');
    const types = findings.map((f) => f.type);
    expect(types).toContain('accident');
    expect(types).toContain('unauthorized_rebrokering_suspicion');
    expect(types).toContain('facility_delay');
    // info-severity facility delay sorts last.
    expect(findings[findings.length - 1]?.type).toBe('facility_delay');
  });
});

describe('tracking exception response (§20.5)', () => {
  it('plans a recover workflow for equipment breakdown', () => {
    expect(planExceptionResponse('equipment_breakdown')).toContain('recover_workflow');
  });

  it('escalates temperature violations to a supervisor and a case', () => {
    const actions = planExceptionResponse('temperature_violation');
    expect(actions).toEqual(expect.arrayContaining(['supervisor_escalation', 'case_creation']));
  });

  it('creates a case carrying the recommended response plan', () => {
    const c = createExceptionCase({
      id: 'x1',
      tenantId: 't1',
      shipmentId: 's1',
      loadId: 'l1',
      finding: { type: 'missed_delivery', severity: 'critical', reason: 'past window' },
      now: '2026-07-15T12:00:00.000Z',
    });
    expect(c.status).toBe('open');
    expect(c.recommendedActions).toContain('appointment_reschedule');
    expect(c.version).toBe(1);
  });

  it('resolving a case bumps version; re-resolving a terminal case conflicts', () => {
    const base: ExceptionCase = createExceptionCase({
      id: 'x1',
      tenantId: 't1',
      shipmentId: 's1',
      loadId: 'l1',
      finding: { type: 'driver_unreachable', severity: 'warning', reason: 'no contact' },
      now: '2026-07-15T12:00:00.000Z',
    });
    const resolved = resolveExceptionCase(base, {
      status: 'resolved',
      by: 'ops-1',
      now: '2026-07-15T12:30:00.000Z',
      resolution: 'driver called back',
    });
    expect(resolved.status).toBe('resolved');
    expect(resolved.resolvedBy).toBe('ops-1');
    expect(resolved.version).toBe(2);
    expect(() =>
      resolveExceptionCase(resolved, { status: 'escalated', by: 'ops-2', now: '2026-07-15T12:40:00.000Z' }),
    ).toThrow(ConflictError);
  });
});
