import type { Repository } from '@relaygrid/contracts';
import type { Ping } from '@relaygrid/domain';
import { buildApplication, type Application } from '@relaygrid/app-core';
import { createLogger } from '@relaygrid/observability';
import { createPool, PgPingRepository } from '@relaygrid/db';
import type { ApiConfig } from './config';

/**
 * Composition root. Chooses concrete adapters from configuration and assembles
 * the Application. Phase 0 ships in-memory adapters as the default so the API
 * boots with zero external infrastructure; setting REPOSITORY_BACKEND=postgres
 * swaps in the RLS-backed repository with no change to service code.
 */
export function composeApplication(config: ApiConfig): Application {
  const logger = createLogger({ level: config.logLevel, base: { service: 'relaygrid-api' } });

  let repository: Repository<Ping> | undefined;
  if (config.repositoryBackend === 'postgres') {
    // The Pool connects lazily, so importing this in memory mode is inert.
    repository = new PgPingRepository(createPool(config.databaseUrl));
    logger.info('using postgres repository backend');
  }

  if (config.workflowBackend === 'temporal') {
    logger.warn(
      'WORKFLOW_BACKEND=temporal is served by the workflow-worker app; the API uses the in-memory client in Phase 0',
    );
  }

  return buildApplication({ logger, repository });
}
