import { z } from 'zod';

/** Canonical event catalog (spec §30.1). Extended per phase. */
export const EVENT_TYPES = [
  'load.created',
  'load.updated',
  'load.revised',
  'load.opened',
  'carrier.created',
  'carrier.imported',
  'carrier.verified',
  'availability.posted',
  'match.generated',
  'outreach.started',
  'offer.submitted',
  'offer.countered',
  'offer.accepted',
  'reservation.created',
  'reservation.released',
  'booking.confirmed',
  'carrier.fell_off',
  'shipment.dispatched',
  'shipment.delivered',
  'document.received',
  'risk.detected',
  'review.requested',
  'review.completed',
  'broker_config.updated',
  // Phase 2 events — TMS & tracking, documents, email
  'integration.registered',
  'integration.enabled',
  'integration.disabled',
  'integration.call_logged',
  'integration.dead_lettered',
  'tms.load_synced',
  'tms.load_reconciled',
  'shipment.created',
  'shipment.status_changed',
  'shipment.tracked',
  'shipment.exception_detected',
  'shipment.exception_resolved',
  'document.classified',
  'pod.received',
  'email.received',
  'email.classified',
  'email.drafted',
  'email.sent',
  // Phase 3 events — carrier dispatcher side
  'driver.created',
  'driver.assigned',
  'carrier_preference.recorded',
  'carrier_preference.confirmed',
  'message.received',
  'message.sent',
  'message.opted_out',
  'message.delivery_updated',
  'recommendation.generated',
  'offer.sent',
  // Use case 1 — carrier availability voice call
  'carrier_call.initiated',
  'carrier_call.completed',
  'appointment.requested',
  'appointment.confirmed',
  'appointment.rescheduled',
  'appointment.review_requested',
  // Phase 4 events — two-sided marketplace
  'risk.assessed',
  'fraud.case_opened',
  'fraud.case_decided',
  'relationship.updated',
  'lane.observed',
  'marketplace.graph_built',
  'rate.recommended',
  'recovery.started',
  'recovery.rematched',
  // Phase 5 events — enterprise platform
  'identity.idp_configured',
  'identity.user_provisioned',
  'identity.user_deactivated',
  'identity.role_defined',
  'edi.received',
  'edi.translated',
  'edi.acknowledged',
  'audit.report_generated',
  'encryption.keyring_configured',
  'encryption.key_rotated',
  'sla.evaluated',
  'dr.assessed',
  // Phase 0 reference-flow event
  'ping.created',
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

/**
 * Event envelope (spec §30.2). Every domain event carries full lineage
 * (correlation + causation), tenant, actor, and schema versioning so the event
 * log is replayable and auditable.
 */
export const EventEnvelopeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  version: z.number().int().nonnegative(),
  tenantId: z.string().min(1),
  aggregateId: z.string().min(1),
  aggregateType: z.string().min(1),
  occurredAt: z.string().datetime(),
  correlationId: z.string().min(1),
  causationId: z.string().nullable(),
  actor: z.object({
    type: z.enum(['user', 'system', 'agent']),
    id: z.string().min(1),
  }),
  payload: z.record(z.unknown()),
  schemaVersion: z.number().int().positive(),
});

export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;
