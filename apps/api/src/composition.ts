import { buildApplication, buildProvidersFromEnv, type Application, type BuildOptions } from '@relaygrid/app-core';
import { createLogger } from '@relaygrid/observability';
import {
  buildPgRepositories,
  createPool,
  OutboxEventBus,
  PgIdempotencyStore,
} from '@relaygrid/db';
import { createTemporalClient, TASK_QUEUE, TemporalWorkflowClient } from '@relaygrid/workflow-client';
import type { ApiConfig } from './config';

/**
 * Composition root. Chooses concrete adapters from configuration and assembles
 * the Application. The default in-memory adapters let the API boot with zero
 * external infrastructure; production backends swap in with no change to any
 * service code:
 *
 *   - REPOSITORY_BACKEND=postgres → RLS-backed durable repositories + the
 *     Postgres idempotency store (Workstreams G0.1 / G1.2);
 *   - EVENT_BACKEND=sqs → the transactional-outbox event bus, so every published
 *     event is durably staged and relayed at-least-once (Workstream G1.2);
 *   - WORKFLOW_BACKEND=temporal → the real Temporal workflow client, so guarded
 *     operations kick off durable, crash-safe workflows (Workstream G1.1).
 */
export async function composeApplication(config: ApiConfig): Promise<Application> {
  const logger = createLogger({ level: config.logLevel, base: { service: 'relaygrid-api' } });

  const ports: BuildOptions = {};
  if (config.repositoryBackend === 'postgres') {
    const pool = createPool(config.databaseUrl);
    Object.assign(ports, buildPgRepositories(pool));
    ports.idempotency = new PgIdempotencyStore(pool);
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

  return buildApplication({ logger, ...ports });
}
