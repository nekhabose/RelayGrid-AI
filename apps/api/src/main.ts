import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { createLogger } from '@relaygrid/observability';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { composeApplication } from './composition';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel, base: { service: 'relaygrid-api' } });
  const app = composeApplication(config);

  const nest = await NestFactory.create(AppModule.forRoot(app), { logger: false });
  await nest.listen(config.port);

  logger.info('relaygrid-api listening', {
    port: config.port,
    repositoryBackend: config.repositoryBackend,
    workflowBackend: config.workflowBackend,
  });
}

bootstrap().catch((err) => {
  console.error('failed to start relaygrid-api', err);
  process.exit(1);
});
