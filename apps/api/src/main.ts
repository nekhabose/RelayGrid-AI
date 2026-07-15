import { createLogger } from '@relaygrid/observability';
import { loadConfig } from './config';
import { createNestApp } from './server';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel, base: { service: 'relaygrid-api' } });

  const nest = await createNestApp(config);
  await nest.listen(config.port);

  logger.info('relaygrid-api listening', {
    port: config.port,
    repositoryBackend: config.repositoryBackend,
    workflowBackend: config.workflowBackend,
    authMode: config.auth.mode,
  });
}

bootstrap().catch((err) => {
  console.error('failed to start relaygrid-api', err);
  process.exit(1);
});
