/** Environment-driven configuration for the composition root. */
export interface ApiConfig {
  port: number;
  logLevel: string;
  repositoryBackend: 'memory' | 'postgres';
  eventBackend: 'memory' | 'sqs';
  workflowBackend: 'memory' | 'temporal';
  databaseUrl?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return {
    port: Number(env.API_PORT ?? 3000),
    logLevel: env.LOG_LEVEL ?? 'info',
    repositoryBackend: (env.REPOSITORY_BACKEND as ApiConfig['repositoryBackend']) ?? 'memory',
    eventBackend: (env.EVENT_BACKEND as ApiConfig['eventBackend']) ?? 'memory',
    workflowBackend: (env.WORKFLOW_BACKEND as ApiConfig['workflowBackend']) ?? 'memory',
    databaseUrl: env.DATABASE_URL,
  };
}
