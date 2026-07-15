import { describe, it, expect } from 'vitest';
import { InvalidTransitionError, ValidationError } from '@relaygrid/contracts';
import {
  assessDriverAssignment,
  assignEquipment,
  createDriver,
  driverStateMachine,
  recordDriverCheckIn,
  type Driver,
  type NewDriverInput,
} from './driver';

const NOW = '2026-07-15T09:00:00.000Z';
let seq = 0;
const nextId = () => `driver-${(seq += 1)}`;

function driverInput(overrides: Partial<NewDriverInput> = {}): NewDriverInput {
  return {
    id: nextId(),
    tenantId: 'tenant-a',
    carrierId: 'carrier-1',
    name: 'Jordan Rivera',
    phone: '+13125550123',
    licenseState: 'il',
    createdBy: 'user-1',
    now: NOW,
    ...overrides,
  };
}

function driver(overrides: Partial<Driver> = {}): Driver {
  return { ...createDriver(driverInput()), ...overrides };
}

describe('driver creation (§10.4)', () => {
  it('creates a driver with normalized defaults', () => {
    const d = createDriver(driverInput());
    expect(d.licenseState).toBe('IL');
    expect(d.licenseVerificationStatus).toBe('unverified');
    expect(d.trackingConsent).toBe(false);
    expect(d.communicationLanguage).toBe('en');
    expect(d.hoursOfServiceRemaining).toBe(11);
    expect(d.status).toBe('active');
    expect(d.version).toBe(1);
  });

  it('collects validation issues', () => {
    expect(() => createDriver(driverInput({ name: '  ' }))).toThrow(ValidationError);
    expect(() => createDriver(driverInput({ phone: '' }))).toThrow(ValidationError);
    expect(() => createDriver(driverInput({ carrierId: '' }))).toThrow(ValidationError);
    expect(() => createDriver(driverInput({ hoursOfServiceRemaining: -1 }))).toThrow(ValidationError);
  });
});

describe('driver reducers', () => {
  it('assigns equipment and bumps version', () => {
    const assigned = assignEquipment(driver(), { truckId: 'truck-9', trailerId: 'trailer-3' });
    expect(assigned.assignedTruckId).toBe('truck-9');
    expect(assigned.assignedTrailerId).toBe('trailer-3');
    expect(assigned.version).toBe(2);
  });

  it('records a check-in without losing prior fields', () => {
    const updated = recordDriverCheckIn(driver({ hoursOfServiceRemaining: 8 }), {
      location: { lat: 41.9, lng: -87.7 },
      hoursOfServiceRemaining: 6,
    });
    expect(updated.currentLocation).toEqual({ lat: 41.9, lng: -87.7 });
    expect(updated.hoursOfServiceRemaining).toBe(6);
    expect(updated.version).toBe(2);
  });
});

describe('driver lifecycle state machine', () => {
  it('allows active → suspended → active', () => {
    expect(driverStateMachine.assertTransition('active', 'suspended')).toBe('suspended');
    expect(driverStateMachine.assertTransition('suspended', 'active')).toBe('active');
  });

  it('rejects transitions to the same state', () => {
    expect(() => driverStateMachine.assertTransition('active', 'active')).toThrow(
      InvalidTransitionError,
    );
  });
});

describe('assessDriverAssignment (§10.4 safety gates)', () => {
  const verified = driver({
    licenseVerificationStatus: 'verified',
    trackingConsent: true,
    hoursOfServiceRemaining: 10,
  });

  it('is eligible when every gate passes', () => {
    const result = assessDriverAssignment(verified, { carrierId: 'carrier-1', tripHoursEstimate: 8 });
    expect(result.eligible).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  it('rejects a wrong-carrier driver', () => {
    const result = assessDriverAssignment(verified, { carrierId: 'carrier-2' });
    expect(result.eligible).toBe(false);
    expect(result.issues).toContain('driver belongs to a different carrier');
  });

  it('requires tracking consent and a verified license', () => {
    const raw = driver({ carrierId: 'carrier-1' });
    const result = assessDriverAssignment(raw, { carrierId: 'carrier-1' });
    expect(result.eligible).toBe(false);
    expect(result.issues).toContain('driver has not granted tracking consent');
    expect(result.issues).toContain('driver license is not verified');
  });

  it('rejects a trip exceeding remaining hours-of-service', () => {
    const result = assessDriverAssignment(verified, { carrierId: 'carrier-1', tripHoursEstimate: 20 });
    expect(result.issues).toContain('insufficient hours-of-service for the trip');
  });

  it('rejects a trip past the home-time deadline', () => {
    const withHomeTime = driver({
      carrierId: 'carrier-1',
      licenseVerificationStatus: 'verified',
      trackingConsent: true,
      homeTimeDeadline: '2026-07-16T00:00:00.000Z',
    });
    const result = assessDriverAssignment(withHomeTime, {
      carrierId: 'carrier-1',
      deliveryMs: Date.parse('2026-07-17T00:00:00.000Z'),
    });
    expect(result.issues).toContain('trip would violate the driver home-time deadline');
  });
});
