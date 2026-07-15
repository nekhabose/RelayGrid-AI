import { createLogger, registerTelemetry } from '@relaygrid/observability';
import { loadConfig } from './config';
import { createNestApp } from './server';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel, base: { service: config.observability.serviceName } });

  // Phase G4: register the OTLP export pipeline when a collector is configured.
  // Unset ⇒ spans/metrics are computed but not exported (safe default).
  if (config.observability.otlpEndpoint) {
    const handle = registerTelemetry({
      endpoint: config.observability.otlpEndpoint,
      serviceName: config.observability.serviceName,
      flushIntervalMs: config.observability.flushIntervalMs,
      onError: (err) => logger.warn('otlp export failed', { error: String(err) }),
    });
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => void handle.shutdown());
    }
    logger.info('OTLP telemetry export wired', { endpoint: config.observability.otlpEndpoint });
  }

  const nest = await createNestApp(config);
  await nest.listen(config.port);

  logger.info('relaygrid-api listening', {
    port: config.port,
    repositoryBackend: config.repositoryBackend,
    workflowBackend: config.workflowBackend,
    authMode: config.auth.mode,
    metricsEnabled: config.observability.metricsEnabled,
  });
}

bootstrap().catch((err) => {
  console.error('failed to start relaygrid-api', err);
  process.exit(1);
});
