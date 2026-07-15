import type {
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
  Carrier,
  Load,
  Ping,
  ReviewRequest,
  TruckAvailability,
} from '@relaygrid/domain';
import { InMemoryEventBus, InMemoryIdempotencyStore } from '@relaygrid/events';
import {
  LoggingAuditSink,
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
import { CoverLoadOrchestrator } from './cover-load-orchestrator';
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
  coverLoad: CoverLoadOrchestrator;
  ports: {
    pings: Repository<Ping>;
    loads: MutableRepository<Load>;
    carriers: MutableRepository<Carrier>;
    availability: MutableRepository<TruckAvailability>;
    reviews: Repository<ReviewRequest>;
    bookings: BookingStore;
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
  availability?: MutableRepository<TruckAvailability>;
  reviews?: Repository<ReviewRequest>;
  bookings?: BookingStore;
  events?: EventBus;
  workflows?: WorkflowClient;
  audit?: AuditSink;
  idempotency?: IdempotencyStore;
}

export function buildApplication(options: BuildOptions = {}): Application {
  const logger = options.logger ?? createLogger();
  const ids = options.ids ?? new UuidGenerator();
  const clock = options.clock ?? new SystemClock();
  const events = options.events ?? new InMemoryEventBus(logger);
  const workflows = options.workflows ?? new InMemoryWorkflowClient(logger);
  const audit = options.audit ?? new LoggingAuditSink(logger);
  const idempotency = options.idempotency ?? new InMemoryIdempotencyStore();

  const pings = options.pings ?? new InMemoryRepository<Ping>();
  const loads = options.loads ?? new InMemoryStore<Load>();
  const carriers = options.carriers ?? new InMemoryStore<Carrier>();
  const availability = options.availability ?? new InMemoryStore<TruckAvailability>();
  const reviews = options.reviews ?? new InMemoryRepository<ReviewRequest>();
  const bookings = options.bookings ?? new InMemoryBookingStore();

  const base: ServiceDeps = { events, workflows, audit, idempotency, ids, clock, logger };

  const pingService = new PingService({ repository: pings, ...base });
  const loadService = new LoadService({ ...base, loads });
  const carrierService = new CarrierService({ ...base, carriers });
  const availabilityService = new AvailabilityService({ ...base, availability });
  const matchingService = new MatchingService({ ...base, loads, carriers, availability });
  const negotiationService = new NegotiationService(base);
  const bookingService = new BookingService({ ...base, loads, availability, bookings });
  const coverLoad = new CoverLoadOrchestrator({
    ...base,
    loadService,
    matchingService,
    negotiationService,
    bookingService,
    reviews,
  });

  return {
    pingService,
    loadService,
    carrierService,
    availabilityService,
    matchingService,
    negotiationService,
    bookingService,
    coverLoad,
    ports: {
      pings,
      loads,
      carriers,
      availability,
      reviews,
      bookings,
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
