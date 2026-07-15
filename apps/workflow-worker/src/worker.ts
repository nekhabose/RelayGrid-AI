import { NativeConnection, Worker } from '@temporalio/worker';
import { createLogger, registerTelemetry } from '@relaygrid/observability';
import {
  buildApplication,
  buildProvidersFromEnv,
  InMemoryWorkflowClient,
  type Application,
  type BuildOptions,
} from '@relaygrid/app-core';
import { InMemoryBroker } from '@relaygrid/events';
import {
  buildPgRepositories,
  createPool,
  OutboxEventBus,
  OutboxRelay,
  PgAuditQuery,
  PgAuditSink,
  PgIdempotencyStore,
  PgOutbox,
} from '@relaygrid/db';
import { TASK_QUEUE } from '@relaygrid/workflow-client';
import { createActivities } from './activities';

/**
 * Temporal worker bootstrap (Workstream G1.1). It:
 *   1. composes the Application backed by the SAME durable Postgres repositories
 *      the API uses, so activities read/write real state;
 *   2. registers the workflows + the real activities (createActivities) that
 *      delegate to app-core services;
 *   3. (Workstream G1.2) runs the transactional-outbox relay, draining staged
 *      events to the broker — the worker process hosts RelayGrid's background
 *      execution: durable workflows AND event delivery.
 *
 * The composed app uses the IN-MEMORY workflow client on purpose: a service that
 * `workflows.start(...)` from inside an activity must not enqueue another Temporal
 * workflow (that would recurse). Workflow kick-off is the API's job; the worker
 * only executes.
 *
 * Survives restarts because workflow state lives in Temporal and business state
 * in Postgres, not in this process (spec §4.5, §33.1).
 */
function composeWorkerApp(logger: ReturnType<typeof createLogger>): {
  app: Application;
  relay: OutboxRelay | null;
} {
  const usePostgres = process.env.REPOSITORY_BACKEND === 'postgres';
  // The worker's activities delegate to app-core services, so it wires the SAME
  // external providers as the API (Phase G2) — an activity that sends/scans/verifies
  // uses the real vendor, not a stub.
  const providers = buildProvidersFromEnv(process.env, logger);
  if (!usePostgres) {
    logger.warn('workflow-worker using in-memory backend — activities are non-durable (dev only)');
    return {
      app: buildApplication({
        logger,
        region: process.env.DR_REGION ?? 'primary',
        workflows: new InMemoryWorkflowClient(logger),
        ...providers,
      }),
      relay: null,
    };
  }

  const pool = createPool(process.env.DATABASE_URL);
  const ports: BuildOptions = buildPgRepositories(pool);
  const app = buildApplication({
    logger,
    region: process.env.DR_REGION ?? 'primary',
    ...ports,
    ...providers,
    idempotency: new PgIdempotencyStore(pool),
    events: new OutboxEventBus(pool, logger),
    workflows: new InMemoryWorkflowClient(logger),
    // Phase G4: activities append to the same immutable audit trail as the API.
    audit: new PgAuditSink(pool),
    auditQuery: new PgAuditQuery(pool),
  });

  // Outbox relay: a dedicated pool (member of relaygrid_relay) drains every
  // tenant's staged events. Single-node broker by default; swap for SQS in prod.
  const relayPool = createPool(process.env.OUTBOX_RELAY_DATABASE_URL ?? process.env.DATABASE_URL);
  const outbox = new PgOutbox(relayPool, logger);
  const broker = new InMemoryBroker(logger);
  const relay = new OutboxRelay(
    outbox,
    broker,
    { pollIntervalMs: Number(process.env.OUTBOX_POLL_MS ?? 1_000) },
    logger,
  );
  return { app, relay };
}

async function run(): Promise<void> {
  const logger = createLogger({ base: { service: 'relaygrid-workflow-worker' } });

  // Phase G4: OTLP telemetry export when a collector is configured (safe no-op otherwise).
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    const handle = registerTelemetry({
      endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
      serviceName: process.env.OTEL_SERVICE_NAME ?? 'relaygrid-workflow-worker',
      onError: (err) => logger.warn('otlp export failed', { error: String(err) }),
    });
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => void handle.shutdown());
    }
    logger.info('OTLP telemetry export wired', { endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT });
  }

  const address = process.env.TEMPORAL_ADDRESS ?? 'localhost:7233';
  const namespace = process.env.TEMPORAL_NAMESPACE ?? 'default';
  const taskQueue = process.env.TEMPORAL_TASK_QUEUE ?? TASK_QUEUE;

  const { app, relay } = composeWorkerApp(logger);
  if (relay) {
    relay.start();
    logger.info('outbox relay running');
  }

  const connection = await NativeConnection.connect({ address });
  const worker = await Worker.create({
    connection,
    namespace,
    taskQueue,
    workflowsPath: require.resolve('./workflows'),
    activities: createActivities(app),
  });

  logger.info('workflow worker started', { address, namespace, taskQueue });
  await worker.run();
  await relay?.stop();
}

run().catch((err) => {
  console.error('workflow worker failed', err);
  process.exit(1);
});
