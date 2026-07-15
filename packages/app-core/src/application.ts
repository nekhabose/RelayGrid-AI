import type {
  AuditSink,
  Clock,
  EventBus,
  IdempotencyStore,
  IdGenerator,
  Logger,
  Repository,
  WorkflowClient,
} from '@relaygrid/contracts';
import type { Ping } from '@relaygrid/domain';
import { InMemoryEventBus, InMemoryIdempotencyStore } from '@relaygrid/events';
import {
  LoggingAuditSink,
  SystemClock,
  UuidGenerator,
  createLogger,
} from '@relaygrid/observability';
import { InMemoryRepository } from './in-memory-repository';
import { InMemoryWorkflowClient } from './in-memory-workflow-client';
import { PingService } from './ping-service';

/**
 * The assembled application: services plus the concrete adapters chosen at the
 * composition root. Adapters are exposed so the HTTP layer can wire health
 * checks and tests can introspect emitted events / audit records.
 */
export interface Application {
  pingService: PingService;
  ports: {
    repository: Repository<Ping>;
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
  repository?: Repository<Ping>;
  events?: EventBus;
  workflows?: WorkflowClient;
  audit?: AuditSink;
  idempotency?: IdempotencyStore;
}

/**
 * Build an Application from ports, defaulting every port to its in-memory
 * adapter. Callers (the api composition root) override individual ports with
 * Postgres / SQS / Temporal adapters based on environment configuration, without
 * changing any service code.
 */
export function buildApplication(options: BuildOptions = {}): Application {
  const logger = options.logger ?? createLogger();
  const ids = options.ids ?? new UuidGenerator();
  const clock = options.clock ?? new SystemClock();
  const repository = options.repository ?? new InMemoryRepository<Ping>();
  const events = options.events ?? new InMemoryEventBus(logger);
  const workflows = options.workflows ?? new InMemoryWorkflowClient(logger);
  const audit = options.audit ?? new LoggingAuditSink(logger);
  const idempotency = options.idempotency ?? new InMemoryIdempotencyStore();

  const pingService = new PingService({
    repository,
    events,
    workflows,
    audit,
    idempotency,
    ids,
    clock,
    logger,
  });

  return {
    pingService,
    ports: { repository, events, workflows, audit, idempotency, ids, clock, logger },
  };
}
