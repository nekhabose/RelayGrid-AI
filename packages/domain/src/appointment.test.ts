import { describe, it, expect } from 'vitest';
import { InvalidTransitionError, ValidationError } from '@relaygrid/contracts';
import {
  applyAppointmentOutcome,
  applyReschedule,
  appointmentStateMachine,
  createAppointmentRequest,
  decideAppointmentOutcome,
  requestReschedule,
  type AppointmentPolicyConfig,
  type NewAppointmentInput,
} from './appointment';

const NOW = '2026-07-15T09:00:00.000Z';
let seq = 0;
const nextId = () => `appt-${(seq += 1)}`;

const policy: AppointmentPolicyConfig = { automationConfidenceThreshold: 0.75 };

function apptInput(overrides: Partial<NewAppointmentInput> = {}): NewAppointmentInput {
  return {
    id: nextId(),
    tenantId: 'tenant-a',
    loadId: 'load-1',
    stop: 'pickup',
    facilityName: 'Chicago DC',
    schedulingChannel: 'facility_api',
    requestedStart: '2026-07-16T08:00:00.000Z',
    requestedEnd: '2026-07-16T12:00:00.000Z',
    createdBy: 'user-1',
    now: NOW,
    ...overrides,
  };
}

describe('appointment creation (§21.2)', () => {
  it('creates a request_pending appointment', () => {
    const appt = createAppointmentRequest(apptInput());
    expect(appt.status).toBe('request_pending');
    expect(appt.version).toBe(1);
  });

  it('validates channel, stop, and window', () => {
    expect(() => createAppointmentRequest(apptInput({ schedulingChannel: 'carrier_pigeon' }))).toThrow(ValidationError);
    expect(() =>
      createAppointmentRequest(apptInput({ requestedStart: '2026-07-16T12:00:00.000Z', requestedEnd: '2026-07-16T08:00:00.000Z' })),
    ).toThrow(ValidationError);
  });
});

describe('decideAppointmentOutcome (§21.3/§21.4)', () => {
  it('confirms when the facility returns a confirmation number', () => {
    const d = decideAppointmentOutcome(policy, {
      schedulingChannel: 'facility_api',
      facilityConfirmed: true,
      confirmationNumber: 'CONF-9',
    });
    expect(d.outcome).toBe('confirmed');
  });

  it('routes an uncertain browser-portal automation to human review', () => {
    expect(
      decideAppointmentOutcome(policy, { schedulingChannel: 'web_portal', automationConfidence: 0.4 }).outcome,
    ).toBe('requires_human_review');
    // Unmeasured confidence is also treated as uncertain.
    expect(decideAppointmentOutcome(policy, { schedulingChannel: 'web_portal' }).outcome).toBe(
      'requires_human_review',
    );
  });

  it('awaits the facility for a high-confidence portal submission', () => {
    expect(
      decideAppointmentOutcome(policy, { schedulingChannel: 'web_portal', automationConfidence: 0.9 }).outcome,
    ).toBe('awaiting_facility');
  });

  it('fails on an explicit facility rejection', () => {
    expect(
      decideAppointmentOutcome(policy, { schedulingChannel: 'email', facilityConfirmed: false }).outcome,
    ).toBe('failed');
  });
});

describe('appointment reducers & lifecycle', () => {
  it('applies a confirmed outcome with details', () => {
    const appt = createAppointmentRequest(apptInput());
    const confirmed = applyAppointmentOutcome(
      appt,
      { outcome: 'confirmed', reason: 'ok' },
      { confirmedStart: '2026-07-16T09:00:00.000Z', confirmedEnd: '2026-07-16T10:00:00.000Z', confirmationNumber: 'CONF-9', dock: '14' },
    );
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.confirmationNumber).toBe('CONF-9');
    expect(confirmed.dock).toBe('14');
  });

  it('supports request → confirm → reschedule → rescheduled', () => {
    const appt = applyAppointmentOutcome(
      createAppointmentRequest(apptInput()),
      { outcome: 'confirmed', reason: 'ok' },
      { confirmationNumber: 'CONF-1' },
    );
    const requested = requestReschedule(appt);
    expect(requested.status).toBe('reschedule_requested');
    const rescheduled = applyReschedule(requested, {
      requestedStart: '2026-07-17T08:00:00.000Z',
      requestedEnd: '2026-07-17T12:00:00.000Z',
    });
    expect(rescheduled.status).toBe('rescheduled');
    expect(rescheduled.requestedStart).toBe('2026-07-17T08:00:00.000Z');
  });

  it('rejects an illegal transition', () => {
    expect(() => appointmentStateMachine.assertTransition('cancelled', 'confirmed')).toThrow(
      InvalidTransitionError,
    );
  });
});
