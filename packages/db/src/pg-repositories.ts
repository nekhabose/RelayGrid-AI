import type { Pool } from 'pg';
import type { BuildOptions, DrDrill, PilotProvisioning, TmsLink } from '@relaygrid/app-core';
import type {
  Appointment,
  BrokerConfig,
  Carrier,
  CarrierCall,
  CarrierOffer,
  CarrierPreference,
  CarrierRelationship,
  CustomRole,
  DocumentRecord,
  Driver,
  EmailMessage,
  ExceptionCase,
  FraudCase,
  IdentityProviderConfig,
  Integration,
  IntegrationCall,
  LaneStats,
  Load,
  ManagedUser,
  Message,
  ReviewRequest,
  RolloutState,
  Shipment,
  SlaTarget,
  TenantKeyRing,
  TrackingEvent,
  TruckAvailability,
} from '@relaygrid/domain';
import { PgBookingStore } from './pg-booking-store';
import { PgPingRepository } from './ping-repository';
import { PgRepository } from './pg-repository';
import { PgStore } from './pg-store';

/**
 * Construct the durable Postgres adapter for every aggregate over a single
 * connection pool (Workstream G0.1). Each versioned aggregate uses the generic
 * optimistic-locked {@link PgStore}; append-only aggregates use
 * {@link PgRepository}; bookings/reservations use the constraint-backed
 * {@link PgBookingStore}. Table names match migrations 0001/0002.
 *
 * Centralised here (rather than inline in the API composition root) so both the
 * API and the workflow-worker — whose activities read and write the SAME durable
 * state — wire identical repositories from one definition (Workstream G1.1).
 */
export function buildPgRepositories(pool: Pool): BuildOptions {
  return {
    pings: new PgPingRepository(pool),
    // Phase 1 aggregates (versioned).
    loads: new PgStore<Load>(pool, 'loads'),
    carriers: new PgStore<Carrier>(pool, 'carriers'),
    carrierCalls: new PgStore<CarrierCall>(pool, 'carrier_calls'),
    availability: new PgStore<TruckAvailability>(pool, 'truck_availability'),
    brokerConfigs: new PgStore<BrokerConfig>(pool, 'broker_configs'),
    reviews: new PgStore<ReviewRequest>(pool, 'review_requests'),
    bookings: new PgBookingStore(pool),
    // Phase 2 aggregates.
    integrations: new PgStore<Integration>(pool, 'integrations'),
    integrationCalls: new PgRepository<IntegrationCall>(pool, 'integration_calls'),
    tmsLinks: new PgRepository<TmsLink>(pool, 'tms_links'),
    shipments: new PgStore<Shipment>(pool, 'shipments'),
    trackingEvents: new PgRepository<TrackingEvent>(pool, 'tracking_events'),
    exceptions: new PgStore<ExceptionCase>(pool, 'exception_cases'),
    documents: new PgStore<DocumentRecord>(pool, 'documents'),
    emails: new PgStore<EmailMessage>(pool, 'emails'),
    // Phase 3 aggregates.
    drivers: new PgStore<Driver>(pool, 'drivers'),
    preferences: new PgStore<CarrierPreference>(pool, 'carrier_preferences'),
    messages: new PgStore<Message>(pool, 'messages'),
    offers: new PgStore<CarrierOffer>(pool, 'carrier_offers'),
    appointments: new PgStore<Appointment>(pool, 'appointments'),
    // Phase 4 aggregates.
    fraudCases: new PgStore<FraudCase>(pool, 'fraud_cases'),
    relationships: new PgStore<CarrierRelationship>(pool, 'carrier_relationships'),
    lanes: new PgStore<LaneStats>(pool, 'lane_stats'),
    // Phase 5 aggregates.
    idpConfigs: new PgStore<IdentityProviderConfig>(pool, 'idp_configs'),
    managedUsers: new PgStore<ManagedUser>(pool, 'managed_users'),
    customRoles: new PgStore<CustomRole>(pool, 'custom_roles'),
    keyRings: new PgStore<TenantKeyRing>(pool, 'tenant_key_rings'),
    slaTargets: new PgStore<SlaTarget>(pool, 'sla_targets'),
    // Phase G4 — DR drill ledger.
    drDrills: new PgStore<DrDrill>(pool, 'dr_drills'),
    // Phase G5 — progressive-delivery rollouts + pilot-tenant backfill ledgers.
    rollouts: new PgStore<RolloutState>(pool, 'rollouts'),
    provisionings: new PgStore<PilotProvisioning>(pool, 'pilot_provisionings'),
  };
}
