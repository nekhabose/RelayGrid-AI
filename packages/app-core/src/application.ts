import type {
  AuditQuery,
  AuditSink,
  Clock,
  EventBus,
  IdempotencyStore,
  IdGenerator,
  Logger,
  MutableRepository,
  Repository,
  WorkflowClient,
} from '@relaygrid/contracts';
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
  KmsProvider,
  LaneStats,
  Load,
  ManagedUser,
  Message,
  Ping,
  ReviewRequest,
  RolloutState,
  Shipment,
  SlaTarget,
  TenantKeyRing,
  TrackingEvent,
  TruckAvailability,
} from '@relaygrid/domain';
import { InMemoryEventBus, InMemoryIdempotencyStore } from '@relaygrid/events';
import type { ModelGateway } from '@relaygrid/ai-gateway';
import type {
  ComplianceProvider,
  EdiTransport,
  EmailProvider,
  InsuranceVerifier,
  LoadBoardProvider,
  MalwareScanner,
  ObjectStore,
  SmsProvider,
  TelematicsProvider,
  TelephonyProvider,
  WhatsAppProvider,
} from '@relaygrid/providers';
import {
  LoggingAuditSink,
  Metrics,
  SystemClock,
  UuidGenerator,
  createLogger,
} from '@relaygrid/observability';
import { InMemoryRepository } from './in-memory-repository';
import { InMemoryStore } from './in-memory-store';
import { InMemoryBookingStore, type BookingStore } from './booking-store';
import { InMemoryWorkflowClient } from './in-memory-workflow-client';
import { PingService } from './ping-service';
import { LoadService } from './load-service';
import { CarrierService } from './carrier-service';
import { AvailabilityService } from './availability-service';
import { MatchingService } from './matching-service';
import { NegotiationService } from './negotiation-service';
import { BookingService } from './booking-service';
import { BrokerConfigService } from './broker-config-service';
import { ReviewService } from './review-service';
import { OutreachService } from './outreach-service';
import { CoverLoadOrchestrator } from './cover-load-orchestrator';
import { AvailabilityCallService } from './availability-call-service';
import { IntegrationService } from './integration-service';
import { TmsSyncService, type TmsLink } from './tms-sync-service';
import { TrackingService } from './tracking-service';
import { DocumentService } from './document-service';
import { EmailService } from './email-service';
import { DriverService } from './driver-service';
import { CarrierPreferenceService } from './carrier-preference-service';
import { MessagingService } from './messaging-service';
import { CarrierRecommendationService } from './carrier-recommendation-service';
import { AppointmentService } from './appointment-service';
import { FraudService } from './fraud-service';
import { RelationshipService } from './relationship-service';
import { MarketplaceService } from './marketplace-service';
import { RecoveryService } from './recovery-service';
import { EnterpriseIdentityService } from './enterprise-identity-service';
import { EdiService } from './edi-service';
import { AuditReportService, SinkAuditQuery } from './audit-report-service';
import { KeyManagementService } from './key-management-service';
import { SlaService } from './sla-service';
import { DrService, type DrDrill } from './dr-service';
import { AiTelemetryService } from './ai-telemetry-service';
import { RetentionService } from './retention-service';
import { LoadBoardService } from './load-board-service';
import { ReleaseService } from './release-service';
import { TenantProvisioningService, type PilotProvisioning } from './tenant-provisioning-service';
import { LaunchReadinessService, type LaunchPosture } from './launch-readiness-service';
import { MockKms } from './mock-kms';
import type { RequestContext } from '@relaygrid/contracts';
import type { ServiceDeps } from './service-context';

/**
 * The assembled application: every Phase 1 service plus the concrete adapters
 * chosen at the composition root. Feature code depends only on ports, so the
 * default in-memory adapters can be swapped for Postgres / SQS / Temporal
 * without touching any service.
 */
export interface Application {
  pingService: PingService;
  loadService: LoadService;
  carrierService: CarrierService;
  availabilityService: AvailabilityService;
  matchingService: MatchingService;
  negotiationService: NegotiationService;
  bookingService: BookingService;
  brokerConfigService: BrokerConfigService;
  reviewService: ReviewService;
  outreachService: OutreachService;
  coverLoad: CoverLoadOrchestrator;
  /** Use case 1 — carrier availability voice call (initiate / context / settle). */
  availabilityCallService: AvailabilityCallService;
  integrationService: IntegrationService;
  tmsSyncService: TmsSyncService;
  trackingService: TrackingService;
  documentService: DocumentService;
  emailService: EmailService;
  driverService: DriverService;
  carrierPreferenceService: CarrierPreferenceService;
  messagingService: MessagingService;
  carrierRecommendationService: CarrierRecommendationService;
  appointmentService: AppointmentService;
  fraudService: FraudService;
  relationshipService: RelationshipService;
  marketplaceService: MarketplaceService;
  recoveryService: RecoveryService;
  enterpriseIdentityService: EnterpriseIdentityService;
  ediService: EdiService;
  auditReportService: AuditReportService;
  keyManagementService: KeyManagementService;
  slaService: SlaService;
  drService: DrService;
  aiTelemetryService: AiTelemetryService;
  retentionService: RetentionService;
  releaseService: ReleaseService;
  provisioningService: TenantProvisioningService;
  launchReadinessService: LaunchReadinessService;
  /** Present only when a load-board provider is wired (Workstream G2.8). */
  loadBoardService?: LoadBoardService;
  ports: {
    pings: Repository<Ping>;
    loads: MutableRepository<Load>;
    carriers: MutableRepository<Carrier>;
    carrierCalls: MutableRepository<CarrierCall>;
    availability: MutableRepository<TruckAvailability>;
    brokerConfigs: MutableRepository<BrokerConfig>;
    reviews: MutableRepository<ReviewRequest>;
    bookings: BookingStore;
    integrations: MutableRepository<Integration>;
    integrationCalls: Repository<IntegrationCall>;
    tmsLinks: Repository<TmsLink>;
    shipments: MutableRepository<Shipment>;
    trackingEvents: Repository<TrackingEvent>;
    exceptions: MutableRepository<ExceptionCase>;
    documents: MutableRepository<DocumentRecord>;
    emails: MutableRepository<EmailMessage>;
    drivers: MutableRepository<Driver>;
    preferences: MutableRepository<CarrierPreference>;
    messages: MutableRepository<Message>;
    offers: MutableRepository<CarrierOffer>;
    appointments: MutableRepository<Appointment>;
    fraudCases: MutableRepository<FraudCase>;
    relationships: MutableRepository<CarrierRelationship>;
    lanes: MutableRepository<LaneStats>;
    idpConfigs: MutableRepository<IdentityProviderConfig>;
    managedUsers: MutableRepository<ManagedUser>;
    customRoles: MutableRepository<CustomRole>;
    keyRings: MutableRepository<TenantKeyRing>;
    slaTargets: MutableRepository<SlaTarget>;
    drDrills: MutableRepository<DrDrill>;
    rollouts: MutableRepository<RolloutState>;
    provisionings: MutableRepository<PilotProvisioning>;
    events: EventBus;
    workflows: WorkflowClient;
    audit: AuditSink;
    idempotency: IdempotencyStore;
    ids: IdGenerator;
    clock: Clock;
    logger: Logger;
  };
}

export interface BuildOptions {
  logger?: Logger;
  ids?: IdGenerator;
  clock?: Clock;
  pings?: Repository<Ping>;
  loads?: MutableRepository<Load>;
  carriers?: MutableRepository<Carrier>;
  carrierCalls?: MutableRepository<CarrierCall>;
  availability?: MutableRepository<TruckAvailability>;
  brokerConfigs?: MutableRepository<BrokerConfig>;
  reviews?: MutableRepository<ReviewRequest>;
  bookings?: BookingStore;
  integrations?: MutableRepository<Integration>;
  integrationCalls?: Repository<IntegrationCall>;
  tmsLinks?: Repository<TmsLink>;
  shipments?: MutableRepository<Shipment>;
  trackingEvents?: Repository<TrackingEvent>;
  exceptions?: MutableRepository<ExceptionCase>;
  documents?: MutableRepository<DocumentRecord>;
  emails?: MutableRepository<EmailMessage>;
  drivers?: MutableRepository<Driver>;
  preferences?: MutableRepository<CarrierPreference>;
  messages?: MutableRepository<Message>;
  offers?: MutableRepository<CarrierOffer>;
  appointments?: MutableRepository<Appointment>;
  fraudCases?: MutableRepository<FraudCase>;
  relationships?: MutableRepository<CarrierRelationship>;
  lanes?: MutableRepository<LaneStats>;
  idpConfigs?: MutableRepository<IdentityProviderConfig>;
  managedUsers?: MutableRepository<ManagedUser>;
  customRoles?: MutableRepository<CustomRole>;
  keyRings?: MutableRepository<TenantKeyRing>;
  slaTargets?: MutableRepository<SlaTarget>;
  /** DR drill ledger (Phase G4). Durable in Postgres; in-memory otherwise. */
  drDrills?: MutableRepository<DrDrill>;
  /** Progressive-delivery rollout ledger (Phase G5). Durable in Postgres. */
  rollouts?: MutableRepository<RolloutState>;
  /** Pilot-tenant backfill ledger (Phase G5). Durable in Postgres. */
  provisionings?: MutableRepository<PilotProvisioning>;
  /**
   * Deployment posture snapshot the launch-readiness go/no-go reads (Phase G5).
   * Supplied by the composition root from config; when absent, launch readiness
   * assumes the dev shape (in-memory, mock-safe) so the default build still boots.
   */
  launchPosture?: LaunchPosture;
  /** Region this instance serves, used to label DR drills (Phase G4). */
  region?: string;
  /** Data-retention window in days (Phase G4). Defaults to ~7 years. */
  dataRetentionDays?: number;
  /** KMS provider for customer-managed keys (defaults to the deterministic mock). */
  kms?: KmsProvider;
  /**
   * External providers (Phase G2). Every field is optional; when absent the
   * corresponding service keeps its pre-G2 record-only behaviour, so the default
   * in-memory build (and every existing test) is unchanged. Each is wired at the
   * composition root from configuration and protected by a circuit breaker inside
   * its service.
   */
  ai?: ModelGateway;
  telephony?: TelephonyProvider;
  sms?: SmsProvider;
  whatsApp?: WhatsAppProvider;
  messagingFrom?: string;
  emailProvider?: EmailProvider;
  emailFrom?: string;
  objectStore?: ObjectStore;
  malwareScanner?: MalwareScanner;
  compliance?: ComplianceProvider;
  insurance?: InsuranceVerifier;
  telematics?: TelematicsProvider;
  loadBoard?: LoadBoardProvider;
  ediTransport?: EdiTransport;
  /** Auto-start shipment tracking when a booking is confirmed (default true). */
  autoStartTracking?: boolean;
  /** Build relationship/lane memory from marketplace events (default true). */
  autoLearnRelationships?: boolean;
  events?: EventBus;
  workflows?: WorkflowClient;
  audit?: AuditSink;
  /** Durable read side of the audit log (Phase G4). Defaults to a bridge over the
   *  in-memory sink; the Postgres backend injects `PgAuditQuery`. */
  auditQuery?: AuditQuery;
  idempotency?: IdempotencyStore;
}

export function buildApplication(options: BuildOptions = {}): Application {
  const logger = options.logger ?? createLogger();
  const ids = options.ids ?? new UuidGenerator();
  const clock = options.clock ?? new SystemClock();
  const events = options.events ?? new InMemoryEventBus(logger);
  const workflows = options.workflows ?? new InMemoryWorkflowClient(logger);
  const audit = options.audit ?? new LoggingAuditSink(logger);
  const auditQuery = options.auditQuery ?? new SinkAuditQuery(audit);
  const idempotency = options.idempotency ?? new InMemoryIdempotencyStore();

  const pings = options.pings ?? new InMemoryRepository<Ping>();
  const loads = options.loads ?? new InMemoryStore<Load>();
  const carriers = options.carriers ?? new InMemoryStore<Carrier>();
  const carrierCalls = options.carrierCalls ?? new InMemoryStore<CarrierCall>();
  const availability = options.availability ?? new InMemoryStore<TruckAvailability>();
  const brokerConfigs = options.brokerConfigs ?? new InMemoryStore<BrokerConfig>();
  const reviews = options.reviews ?? new InMemoryStore<ReviewRequest>();
  const bookings = options.bookings ?? new InMemoryBookingStore();
  const integrations = options.integrations ?? new InMemoryStore<Integration>();
  const integrationCalls = options.integrationCalls ?? new InMemoryRepository<IntegrationCall>();
  const tmsLinks = options.tmsLinks ?? new InMemoryRepository<TmsLink>();
  const shipments = options.shipments ?? new InMemoryStore<Shipment>();
  const trackingEvents = options.trackingEvents ?? new InMemoryRepository<TrackingEvent>();
  const exceptions = options.exceptions ?? new InMemoryStore<ExceptionCase>();
  const documents = options.documents ?? new InMemoryStore<DocumentRecord>();
  const emails = options.emails ?? new InMemoryStore<EmailMessage>();
  const drivers = options.drivers ?? new InMemoryStore<Driver>();
  const preferences = options.preferences ?? new InMemoryStore<CarrierPreference>();
  const messages = options.messages ?? new InMemoryStore<Message>();
  const offers = options.offers ?? new InMemoryStore<CarrierOffer>();
  const appointments = options.appointments ?? new InMemoryStore<Appointment>();
  const fraudCases = options.fraudCases ?? new InMemoryStore<FraudCase>();
  const relationshipsRepo = options.relationships ?? new InMemoryStore<CarrierRelationship>();
  const lanes = options.lanes ?? new InMemoryStore<LaneStats>();
  const idpConfigs = options.idpConfigs ?? new InMemoryStore<IdentityProviderConfig>();
  const managedUsers = options.managedUsers ?? new InMemoryStore<ManagedUser>();
  const customRoles = options.customRoles ?? new InMemoryStore<CustomRole>();
  const keyRings = options.keyRings ?? new InMemoryStore<TenantKeyRing>();
  const slaTargets = options.slaTargets ?? new InMemoryStore<SlaTarget>();
  const drDrills = options.drDrills ?? new InMemoryStore<DrDrill>();
  const rollouts = options.rollouts ?? new InMemoryStore<RolloutState>();
  const provisionings = options.provisionings ?? new InMemoryStore<PilotProvisioning>();
  const kms = options.kms ?? new MockKms();

  const base: ServiceDeps = { events, workflows, audit, idempotency, ids, clock, logger };

  const pingService = new PingService({ repository: pings, ...base });
  const loadService = new LoadService({ ...base, loads });
  const carrierService = new CarrierService({ ...base, carriers });
  const availabilityService = new AvailabilityService({ ...base, availability });
  const matchingService = new MatchingService({ ...base, loads, carriers, availability, ai: options.ai });
  const negotiationService = new NegotiationService(base);
  const bookingService = new BookingService({ ...base, loads, availability, bookings });
  const brokerConfigService = new BrokerConfigService({ ...base, brokerConfigs });
  const reviewService = new ReviewService({ ...base, reviews });
  const outreachService = new OutreachService(base);
  const coverLoad = new CoverLoadOrchestrator({
    ...base,
    loadService,
    matchingService,
    negotiationService,
    bookingService,
    outreachService,
    reviewService,
    brokerConfigs,
  });
  // Use case 1 — carrier availability voice call. Telephony is optional: when
  // Twilio is unwired the call is recorded but not dialed, so the flow is fully
  // testable without a phone.
  const availabilityCallService = new AvailabilityCallService({
    ...base,
    carrierCalls,
    carriers,
    loads,
    telephony: options.telephony,
    messagingFrom: options.messagingFrom,
    sms: options.sms,
    emailProvider: options.emailProvider,
    emailFrom: options.emailFrom,
  });

  // Phase 2 services.
  const integrationService = new IntegrationService({ ...base, integrations, calls: integrationCalls });
  const trackingService = new TrackingService({
    ...base,
    shipments,
    trackingEvents,
    exceptions,
    telematics: options.telematics,
  });
  const documentService = new DocumentService({
    ...base,
    documents,
    loads,
    trackingService,
    objectStore: options.objectStore,
    malwareScanner: options.malwareScanner,
  });
  const emailService = new EmailService({
    ...base,
    emails,
    emailProvider: options.emailProvider,
    emailFrom: options.emailFrom,
  });
  const tmsSyncService = new TmsSyncService({
    ...base,
    loadService,
    loads,
    links: tmsLinks,
    integrations,
    integrationService,
    reviewService,
  });

  // Phase 3 services — carrier dispatcher side.
  const driverService = new DriverService({ ...base, drivers, reviews: reviewService });
  const carrierPreferenceService = new CarrierPreferenceService({ ...base, preferences });
  const messagingService = new MessagingService({
    ...base,
    messages,
    sms: options.sms,
    whatsApp: options.whatsApp,
    messagingFrom: options.messagingFrom,
  });
  const carrierRecommendationService = new CarrierRecommendationService({
    ...base,
    offers,
    loads,
    carriers,
    availability,
    reviews: reviewService,
  });
  const appointmentService = new AppointmentService({ ...base, appointments, reviews: reviewService });

  // Phase 4 services — two-sided marketplace.
  const fraudService = new FraudService({
    ...base,
    cases: fraudCases,
    compliance: options.compliance,
    insurance: options.insurance,
  });
  const relationshipService = new RelationshipService({ ...base, relationships: relationshipsRepo, lanes });
  const marketplaceService = new MarketplaceService({
    ...base,
    loads,
    carriers,
    availability,
    relationships: relationshipService,
  });
  const recoveryService = new RecoveryService({
    ...base,
    loads,
    bookings,
    matchingService,
    reviews: reviewService,
  });

  // Phase 5 services — enterprise platform.
  const enterpriseIdentityService = new EnterpriseIdentityService({
    ...base,
    idpConfigs,
    managedUsers,
    customRoles,
  });
  const ediService = new EdiService({
    ...base,
    loadService,
    loads,
    trackingService,
    transport: options.ediTransport,
  });
  const loadBoardService = options.loadBoard
    ? new LoadBoardService({ ...base, loadService, loadBoard: options.loadBoard })
    : undefined;
  const auditReportService = new AuditReportService(base, auditQuery);
  const keyManagementService = new KeyManagementService({ ...base, keyRings, kms });
  const slaService = new SlaService({ ...base, slaTargets });
  const drService = new DrService({ ...base, drDrills, region: options.region ?? 'primary' });
  const aiTelemetryService = new AiTelemetryService(base, options.ai);
  const retentionService = new RetentionService({
    ...base,
    drivers,
    dataRetentionDays: options.dataRetentionDays ?? 2555,
  });

  // Phase G5 — launch readiness (progressive delivery, pilot backfill, go/no-go).
  const releaseService = new ReleaseService({ ...base, rollouts });
  const provisioningService = new TenantProvisioningService({
    ...base,
    provisionings,
    carrierService,
    loadService,
  });
  const launchReadinessService = new LaunchReadinessService({
    ...base,
    posture: options.launchPosture ?? {
      environment: 'development',
      authMode: 'mock',
      repositoryBackend: 'memory',
      eventBackend: 'memory',
      workflowBackend: 'memory',
      observabilityConfigured: false,
      drTarget: { rpoMinutes: 5, rtoMinutes: 60, minHealthyRegions: 2 },
    },
    drService,
    slaService,
    releaseService,
    provisioningService,
  });

  // Phase G4: business-KPI metrics + online AI signals fed from domain events, so
  // the /metrics registry and the §37.2 online evaluator reflect real activity.
  events.subscribe('load.created', () => Metrics.loadsCreated().inc());
  events.subscribe('risk.assessed', (event) => {
    if ((event.payload as { action?: string }).action === 'block') Metrics.fraudBlocks().inc();
  });
  events.subscribe('booking.confirmed', () => {
    Metrics.bookingsCreated().inc();
    options.ai?.recordOnline({ bookingSuccesses: 1 });
  });
  events.subscribe('review.completed', () => options.ai?.recordOnline({ escalationOutcomes: 1 }));

  // Event-driven tracking handoff (spec §19.1 step 14): a confirmed booking starts
  // a shipment. Reconstructs a system context from the event envelope so tracking
  // begins autonomously without an inbound request.
  if (options.autoStartTracking !== false) {
    events.subscribe('booking.confirmed', async (event) => {
      const payload = event.payload as { loadId?: string; carrierId?: string };
      if (!payload.loadId || !payload.carrierId) return;
      const systemCtx: RequestContext = {
        tenantId: event.tenantId,
        userId: 'system',
        roles: ['integration_service'],
        correlationId: event.correlationId,
        actorType: 'system',
      };
      try {
        await trackingService.startShipment(systemCtx, {
          loadId: payload.loadId,
          bookingId: event.aggregateId,
          carrierId: payload.carrierId,
        });
      } catch (err) {
        logger.error('failed to auto-start shipment tracking', {
          bookingId: event.aggregateId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  // Event-driven relationship memory & lane intelligence (spec §3.2 / Phase 4):
  // the marketplace graphs grow autonomously from marketplace events. Each
  // handler reconstructs a system context from the envelope so learning happens
  // without an inbound request, and failures are isolated by the bus.
  if (options.autoLearnRelationships !== false) {
    const systemCtxFor = (event: { tenantId: string; correlationId: string }): RequestContext => ({
      tenantId: event.tenantId,
      userId: 'system',
      roles: ['integration_service'],
      correlationId: event.correlationId,
      actorType: 'system',
    });

    events.subscribe('offer.sent', async (event) => {
      const payload = event.payload as { carrierId?: string };
      if (!payload.carrierId) return;
      try {
        await relationshipService.recordOutcome(systemCtxFor(event), {
          carrierId: payload.carrierId,
          outcome: 'offered',
        });
      } catch (err) {
        logger.error('failed to record offer relationship', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    events.subscribe('booking.confirmed', async (event) => {
      const payload = event.payload as { loadId?: string; carrierId?: string; rateCents?: number };
      if (!payload.carrierId) return;
      const ctx = systemCtxFor(event);
      try {
        await relationshipService.recordOutcome(ctx, { carrierId: payload.carrierId, outcome: 'accepted' });
        await relationshipService.recordOutcome(ctx, { carrierId: payload.carrierId, outcome: 'booked' });
        // Feed the lane rate model from the booked load's lane.
        if (payload.loadId && payload.rateCents) {
          const load = await loads.findById(ctx, payload.loadId);
          if (load) {
            await relationshipService.recordRate(ctx, {
              originState: load.pickup.state,
              destState: load.delivery.state,
              equipment: load.equipment,
              rateCents: payload.rateCents,
            });
          }
        }
      } catch (err) {
        logger.error('failed to learn from booking', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    events.subscribe('carrier.fell_off', async (event) => {
      const payload = event.payload as { carrierId?: string | null };
      if (!payload.carrierId) return;
      try {
        await relationshipService.recordOutcome(systemCtxFor(event), {
          carrierId: payload.carrierId,
          outcome: 'fell_off',
        });
      } catch (err) {
        logger.error('failed to record falloff relationship', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  return {
    pingService,
    loadService,
    carrierService,
    availabilityService,
    matchingService,
    negotiationService,
    bookingService,
    brokerConfigService,
    reviewService,
    outreachService,
    coverLoad,
    availabilityCallService,
    integrationService,
    tmsSyncService,
    trackingService,
    documentService,
    emailService,
    driverService,
    carrierPreferenceService,
    messagingService,
    carrierRecommendationService,
    appointmentService,
    fraudService,
    relationshipService,
    marketplaceService,
    recoveryService,
    enterpriseIdentityService,
    ediService,
    auditReportService,
    keyManagementService,
    slaService,
    drService,
    aiTelemetryService,
    retentionService,
    releaseService,
    provisioningService,
    launchReadinessService,
    loadBoardService,
    ports: {
      pings,
      loads,
      carriers,
      carrierCalls,
      availability,
      brokerConfigs,
      reviews,
      bookings,
      integrations,
      integrationCalls,
      tmsLinks,
      shipments,
      trackingEvents,
      exceptions,
      documents,
      emails,
      drivers,
      preferences,
      messages,
      offers,
      appointments,
      fraudCases,
      relationships: relationshipsRepo,
      lanes,
      idpConfigs,
      managedUsers,
      customRoles,
      keyRings,
      slaTargets,
      drDrills,
      rollouts,
      provisionings,
      events,
      workflows,
      audit,
      idempotency,
      ids,
      clock,
      logger,
    },
  };
}
