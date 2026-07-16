import { buildApplication, buildProvidersFromEnv, type Application, type BuildOptions } from '@relaygrid/app-core';
import { createLogger } from '@relaygrid/observability';
import {
  buildPgRepositories,
  createPool,
  OutboxEventBus,
  PgAuditQuery,
  PgAuditSink,
  PgIdempotencyStore,
} from '@relaygrid/db';
import { createTemporalClient, TASK_QUEUE, TemporalWorkflowClient } from '@relaygrid/workflow-client';
import type { ApiConfig } from './config';
import { HealthAggregator } from './health/health-aggregator';

export interface ComposedApp {
  app: Application;
  /** Readiness probes over the wired backends (Phase G4). */
  health: HealthAggregator;
}

/**
 * Composition root. Chooses concrete adapters from configuration and assembles
 * the Application. The default in-memory adapters let the API boot with zero
 * external infrastructure; production backends swap in with no change to any
 * service code:
 *
 *   - REPOSITORY_BACKEND=postgres → RLS-backed durable repositories + the
 *     Postgres idempotency store (Workstreams G0.1 / G1.2), the immutable audit
 *     sink (Phase G4), and a real DB readiness probe;
 *   - EVENT_BACKEND=sqs → the transactional-outbox event bus, so every published
 *     event is durably staged and relayed at-least-once (Workstream G1.2);
 *   - WORKFLOW_BACKEND=temporal → the real Temporal workflow client, so guarded
 *     operations kick off durable, crash-safe workflows (Workstream G1.1).
 */
export async function composeApplication(config: ApiConfig): Promise<ComposedApp> {
  const logger = createLogger({ level: config.logLevel, base: { service: config.observability.serviceName } });
  const health = new HealthAggregator();

  const ports: BuildOptions = {};
  if (config.repositoryBackend === 'postgres') {
    const pool = createPool(config.databaseUrl);
    Object.assign(ports, buildPgRepositories(pool));
    ports.idempotency = new PgIdempotencyStore(pool);
    // Phase G4: append audit records to the immutable `audit_log` table and serve
    // compliance reports from the durable trail (not the in-process array).
    ports.audit = new PgAuditSink(pool);
    ports.auditQuery = new PgAuditQuery(pool);
    // Phase G4: real readiness — the DB is actually pinged, not assumed ok.
    health.register('database', async () => {
      const { rows } = await pool.query('SELECT 1 AS ok');
      return rows[0]?.ok === 1;
    });
    logger.info('using postgres repository backend (durable, RLS-enforced)');
    if (config.eventBackend === 'sqs') {
      ports.events = new OutboxEventBus(pool, logger);
      logger.info('using transactional-outbox event bus (durable, at-least-once)');
    }
  } else {
    logger.warn('using in-memory repository backend — state is lost on restart (dev/test only)');
  }

  if (config.workflowBackend === 'temporal') {
    const address = process.env.TEMPORAL_ADDRESS ?? 'localhost:7233';
    const namespace = process.env.TEMPORAL_NAMESPACE ?? 'default';
    const client = await createTemporalClient({ address, namespace });
    ports.workflows = new TemporalWorkflowClient(client, TASK_QUEUE, logger);
    logger.info('using temporal workflow backend (durable execution)', { address, namespace });
  }

  // External providers + the AI layer (Phase G2). Wires the real vendor adapters
  // that are configured; everything else stays on its safe default.
  Object.assign(ports, buildProvidersFromEnv(process.env, logger));

  const app = buildApplication({
    logger,
    region: config.resilience.region,
    dataRetentionDays: config.resilience.dataRetentionDays,
    // Phase G5 — the deployment posture the launch-readiness go/no-go reads.
    launchPosture: {
      environment: config.nodeEnv,
      authMode: config.auth.mode,
      repositoryBackend: config.repositoryBackend,
      eventBackend: config.eventBackend,
      workflowBackend: config.workflowBackend,
      observabilityConfigured: Boolean(config.observability.otlpEndpoint),
      drTarget: {
        rpoMinutes: config.resilience.rpoMinutes,
        rtoMinutes: config.resilience.rtoMinutes,
        minHealthyRegions: config.resilience.minHealthyRegions,
      },
    },
    ...ports,
  });
  return { app, health };
}
