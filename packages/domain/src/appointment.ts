import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';
import { StateMachine } from './state-machine';

/**
 * Appointment scheduling (spec §21 / plan Phase 3 Epic 3.5). Pickup/delivery
 * appointments are requested across scheduling channels (§21.1) and move through
 * the §21.3 status machine. For facility portals without an API the platform may
 * use browser automation (§21.4) — but an UNCERTAIN automation result never
 * self-confirms: `decideAppointmentOutcome` routes it to `requires_human_review`
 * so a person validates it (§26.7, §26.8). The Playwright worker + credential
 * vault that produces those results is a seam wired at the composition root
 * (deferred).
 */

/** Scheduling channels (§21.1). */
export const SCHEDULING_CHANNELS = [
  'facility_api',
  'email',
  'phone',
  'edi',
  'web_portal',
  'manual',
] as const;
export type SchedulingChannel = (typeof SCHEDULING_CHANNELS)[number];

export function isSchedulingChannel(value: string): value is SchedulingChannel {
  return (SCHEDULING_CHANNELS as readonly string[]).includes(value);
}

/** Appointment statuses (§21.3). */
export const APPOINTMENT_STATUSES = [
  'not_requested',
  'request_pending',
  'awaiting_facility',
  'confirmed',
  'reschedule_requested',
  'rescheduled',
  'failed',
  'requires_human_review',
  'cancelled',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const appointmentStateMachine = new StateMachine<AppointmentStatus>({
  not_requested: ['request_pending', 'cancelled'],
  request_pending: ['awaiting_facility', 'confirmed', 'failed', 'requires_human_review', 'cancelled'],
  awaiting_facility: ['confirmed', 'reschedule_requested', 'failed', 'requires_human_review', 'cancelled'],
  confirmed: ['reschedule_requested', 'cancelled'],
  reschedule_requested: ['rescheduled', 'failed', 'requires_human_review', 'cancelled'],
  rescheduled: ['confirmed', 'reschedule_requested', 'cancelled'],
  requires_human_review: ['confirmed', 'awaiting_facility', 'failed', 'cancelled'],
  failed: ['request_pending', 'cancelled'],
  cancelled: [],
});

export interface Appointment extends TenantOwned {
  id: string;
  tenantId: string;
  loadId: string;
  shipmentId: string | null;
  stop: 'pickup' | 'delivery';
  facilityName: string;
  schedulingChannel: SchedulingChannel;
  /** Requested acceptable window (§21.2). */
  requestedStart: string;
  requestedEnd: string;
  confirmedStart: string | null;
  confirmedEnd: string | null;
  confirmationNumber: string | null;
  dock: string | null;
  contactName: string | null;
  instructions: string | null;
  status: AppointmentStatus;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface NewAppointmentInput {
  id: string;
  tenantId: string;
  loadId: string;
  shipmentId?: string | null;
  stop: 'pickup' | 'delivery';
  facilityName: string;
  schedulingChannel: string;
  requestedStart: string;
  requestedEnd: string;
  contactName?: string | null;
  instructions?: string | null;
  createdBy: string;
  now: string;
}

export function createAppointmentRequest(input: NewAppointmentInput): Appointment {
  const issues: string[] = [];
  if (!input.loadId.trim()) issues.push('loadId is required');
  if (!input.facilityName.trim()) issues.push('facilityName is required');
  if (!isSchedulingChannel(input.schedulingChannel)) {
    issues.push(`unknown scheduling channel: ${input.schedulingChannel}`);
  }
  if (input.stop !== 'pickup' && input.stop !== 'delivery') issues.push('stop must be pickup or delivery');
  if (Date.parse(input.requestedStart) > Date.parse(input.requestedEnd)) {
    issues.push('requestedStart must not be after requestedEnd');
  }
  if (issues.length > 0) throw new ValidationError('Appointment failed validation', issues);
  return {
    id: input.id,
    tenantId: input.tenantId,
    loadId: input.loadId,
    shipmentId: input.shipmentId ?? null,
    stop: input.stop,
    facilityName: input.facilityName.trim(),
    schedulingChannel: input.schedulingChannel as SchedulingChannel,
    requestedStart: input.requestedStart,
    requestedEnd: input.requestedEnd,
    confirmedStart: null,
    confirmedEnd: null,
    confirmationNumber: null,
    dock: null,
    contactName: input.contactName ?? null,
    instructions: input.instructions ?? null,
    status: 'request_pending',
    createdBy: input.createdBy,
    createdAt: input.now,
    version: 1,
  };
}

export type AppointmentOutcome = 'confirmed' | 'awaiting_facility' | 'requires_human_review' | 'failed';

export interface AppointmentPolicyConfig {
  /** Below this, a browser-automation result must be human-reviewed (§21.4). */
  automationConfidenceThreshold: number;
}

export interface AppointmentAttempt {
  schedulingChannel: SchedulingChannel;
  /** Confidence of a browser-automation scrape/submit (§21.4), 0..1. */
  automationConfidence?: number;
  facilityConfirmed?: boolean;
  confirmationNumber?: string | null;
}

export interface AppointmentOutcomeDecision {
  outcome: AppointmentOutcome;
  reason: string;
}

/**
 * Decide the outcome of a scheduling attempt (§21.3/§21.4). A facility that
 * confirmed with a confirmation number is `confirmed`; a low-confidence (or
 * unmeasured) browser-portal automation is ALWAYS routed to human review; an
 * explicit facility rejection is `failed`; anything else awaits the facility.
 * Deterministic — the model never self-confirms an appointment.
 */
export function decideAppointmentOutcome(
  config: AppointmentPolicyConfig,
  attempt: AppointmentAttempt,
): AppointmentOutcomeDecision {
  if (attempt.facilityConfirmed && attempt.confirmationNumber) {
    return { outcome: 'confirmed', reason: 'facility confirmed with a confirmation number' };
  }
  if (attempt.schedulingChannel === 'web_portal') {
    if (attempt.automationConfidence === undefined || attempt.automationConfidence < config.automationConfidenceThreshold) {
      return { outcome: 'requires_human_review', reason: 'browser automation result is uncertain' };
    }
    return { outcome: 'awaiting_facility', reason: 'portal request submitted, awaiting facility' };
  }
  if (attempt.facilityConfirmed === false) {
    return { outcome: 'failed', reason: 'facility rejected the request' };
  }
  return { outcome: 'awaiting_facility', reason: 'request submitted, awaiting facility' };
}

/** Move an appointment to the decided outcome status. Pure; asserts the transition. */
export function applyAppointmentOutcome(
  appt: Appointment,
  decision: AppointmentOutcomeDecision,
  details: { confirmedStart?: string; confirmedEnd?: string; confirmationNumber?: string | null; dock?: string | null },
): Appointment {
  const status = appointmentStateMachine.assertTransition(appt.status, decision.outcome);
  const confirmed = decision.outcome === 'confirmed';
  return {
    ...appt,
    status,
    confirmedStart: confirmed ? details.confirmedStart ?? appt.confirmedStart : appt.confirmedStart,
    confirmedEnd: confirmed ? details.confirmedEnd ?? appt.confirmedEnd : appt.confirmedEnd,
    confirmationNumber: confirmed ? details.confirmationNumber ?? appt.confirmationNumber : appt.confirmationNumber,
    dock: confirmed ? details.dock ?? appt.dock : appt.dock,
    version: appt.version + 1,
  };
}

/** Request a reschedule of a confirmed/awaiting appointment (§21.3). Pure. */
export function requestReschedule(appt: Appointment): Appointment {
  const status = appointmentStateMachine.assertTransition(appt.status, 'reschedule_requested');
  return { ...appt, status, version: appt.version + 1 };
}

/** Apply a new confirmed window after a reschedule (§21.3). Pure. */
export function applyReschedule(
  appt: Appointment,
  window: { requestedStart: string; requestedEnd: string },
): Appointment {
  const status = appointmentStateMachine.assertTransition(appt.status, 'rescheduled');
  return {
    ...appt,
    status,
    requestedStart: window.requestedStart,
    requestedEnd: window.requestedEnd,
    version: appt.version + 1,
  };
}
