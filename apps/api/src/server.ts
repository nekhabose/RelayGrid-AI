import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import type { ApiConfig } from './config';
import { composeApplication } from './composition';
import { corsOptions, rateLimiter, securityHeaders } from './common/security';

/**
 * Assemble the Nest HTTP application with edge hardening applied (Workstream
 * G0.3). Shared by the production bootstrap (main.ts) and the automated edge
 * test, so the security middleware chain under test is exactly the one that
 * ships.
 */
export async function createNestApp(config: ApiConfig): Promise<NestExpressApplication> {
  const { app, health } = await composeApplication(config);
  const nest = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(app, config, health), {
    logger: false,
  });
  if (config.edge.trustProxy) nest.set('trust proxy', true);
  nest.enableCors(corsOptions(config.edge));
  nest.use(securityHeaders());
  nest.use(rateLimiter(config.edge));
  return nest;
}
