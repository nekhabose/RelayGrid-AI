import type { Logger } from '@relaygrid/contracts';
import type {
  Appointment,
  BrokerConfig,
  Carrier,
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
  Shipment,
  SlaTarget,
  TenantKeyRing,
  TrackingEvent,
  TruckAvailability,
} from '@relaygrid/domain';
import { buildApplication, type Application, type BuildOptions, type TmsLink } from '@relaygrid/app-core';
import { createLogger } from '@relaygrid/observability';
import { createPool, PgBookingStore, PgPingRepository, PgRepository, PgStore } from '@relaygrid/db';
import type { ApiConfig } from './config';

type Pool = ReturnType<typeof createPool>;

/**
 * Composition root. Chooses concrete adapters from configuration and assembles
 * the Application. The default in-memory adapters let the API boot with zero
 * external infrastructure; REPOSITORY_BACKEND=postgres swaps in the RLS-backed,
 * durable repositories (Workstream G0.1) with no change to any service code.
 */
export function composeApplication(config: ApiConfig): Application {
  const logger = createLogger({ level: config.logLevel, base: { service: 'relaygrid-api' } });

  let ports: BuildOptions = {};
  if (config.repositoryBackend === 'postgres') {
    ports = buildPostgresPorts(createPool(config.databaseUrl), logger);
    logger.info('using postgres repository backend (durable, RLS-enforced)');
  } else {
    logger.warn('using in-memory repository backend — state is lost on restart (dev/test only)');
  }

  if (config.workflowBackend === 'temporal') {
    logger.warn(
      'WORKFLOW_BACKEND=temporal is served by the workflow-worker app; the API uses the in-memory client until Phase G1',
    );
  }

  return buildApplication({ logger, ...ports });
}

/**
 * Construct the durable Postgres adapter for every aggregate over a single
 * connection pool. Each versioned aggregate uses the generic optimistic-locked
 * PgStore; append-only aggregates use PgRepository; bookings/reservations use the
 * constraint-backed PgBookingStore. Table names match migration 0002 / 0001.
 */
function buildPostgresPorts(pool: Pool, _logger: Logger): BuildOptions {
  return {
    pings: new PgPingRepository(pool),
    // Phase 1 aggregates (versioned).
    loads: new PgStore<Load>(pool, 'loads'),
    carriers: new PgStore<Carrier>(pool, 'carriers'),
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
  };
}
