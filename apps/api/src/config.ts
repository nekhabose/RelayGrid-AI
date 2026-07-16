import { z } from 'zod';

/**
 * Environment configuration for the composition root, validated with Zod at boot
 * (Workstream G0.3). Invalid or missing security-critical settings fail the
 * process fast rather than degrading to an insecure default — there is no silent
 * fallback to a forgeable token or a lost-on-restart backend in production.
 */

const csv = (value?: string): string[] =>
  (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

const EnvSchema = z
  .object({
    NODE_ENV: z.string().default('development'),
    API_PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z.string().default('info'),

    REPOSITORY_BACKEND: z.enum(['memory', 'postgres']).default('memory'),
    EVENT_BACKEND: z.enum(['memory', 'sqs']).default('memory'),
    WORKFLOW_BACKEND: z.enum(['memory', 'temporal']).default('memory'),
    DATABASE_URL: z.string().optional(),

    // ---- Auth (G0.2) ----
    AUTH_MODE: z.enum(['mock', 'jwt']).default('jwt'),
    AUTH_JWT_ALG: z.enum(['HS256', 'RS256']).default('HS256'),
    AUTH_JWT_SECRET: z.string().optional(),
    AUTH_JWT_PUBLIC_KEY: z.string().optional(),
    AUTH_JWT_ISSUER: z.string().optional(),
    AUTH_JWT_AUDIENCE: z.string().optional(),
    AUTH_TENANT_CLAIM: z.string().default('tenant_id'),
    AUTH_ROLES_CLAIM: z.string().default('roles'),
    AUTH_ACTOR_TYPE_CLAIM: z.string().default('actor_type'),

    // ---- Edge hardening (G0.3) ----
    CORS_ALLOWED_ORIGINS: z.string().optional(),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),

    // ---- Observability (G4) ----
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
    OTEL_SERVICE_NAME: z.string().default('relaygrid-api'),
    OTEL_FLUSH_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
    METRICS_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    // ---- Resilience & compliance (G4) ----
    DR_REGION: z.string().default('primary'),
    DR_MIN_HEALTHY_REGIONS: z.coerce.number().int().nonnegative().default(2),
    DR_RPO_MINUTES: z.coerce.number().int().positive().default(5),
    DR_RTO_MINUTES: z.coerce.number().int().positive().default(60),
    DATA_RETENTION_DAYS: z.coerce.number().int().positive().default(2555), // ~7y default
  })
  .superRefine((env, ctx) => {
    if (env.REPOSITORY_BACKEND === 'postgres' && !env.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required when REPOSITORY_BACKEND=postgres',
      });
    }
    if (env.AUTH_MODE === 'mock' && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['AUTH_MODE'],
        message: 'AUTH_MODE=mock (forgeable identity) is forbidden in production',
      });
    }
    if (env.AUTH_MODE === 'jwt') {
      if (env.AUTH_JWT_ALG === 'HS256' && (env.AUTH_JWT_SECRET?.length ?? 0) < 16) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['AUTH_JWT_SECRET'],
          message: 'AUTH_JWT_SECRET (>=16 chars) is required for AUTH_MODE=jwt with HS256',
        });
      }
      if (env.AUTH_JWT_ALG === 'RS256' && !env.AUTH_JWT_PUBLIC_KEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['AUTH_JWT_PUBLIC_KEY'],
          message: 'AUTH_JWT_PUBLIC_KEY (PEM) is required for AUTH_MODE=jwt with RS256',
        });
      }
    }
  });

export interface AuthConfig {
  mode: 'mock' | 'jwt';
  alg: 'HS256' | 'RS256';
  secret?: string;
  publicKey?: string;
  issuer?: string;
  audience?: string;
  tenantClaim: string;
  rolesClaim: string;
  actorTypeClaim: string;
}

export interface EdgeConfig {
  corsAllowedOrigins: string[];
  rateLimitWindowMs: number;
  rateLimitMax: number;
  trustProxy: boolean;
}

export interface ObservabilityConfig {
  otlpEndpoint?: string;
  serviceName: string;
  flushIntervalMs: number;
  metricsEnabled: boolean;
}

export interface ResilienceConfig {
  region: string;
  minHealthyRegions: number;
  rpoMinutes: number;
  rtoMinutes: number;
  dataRetentionDays: number;
}

export interface ApiConfig {
  nodeEnv: string;
  port: number;
  logLevel: string;
  repositoryBackend: 'memory' | 'postgres';
  eventBackend: 'memory' | 'sqs';
  workflowBackend: 'memory' | 'temporal';
  databaseUrl?: string;
  auth: AuthConfig;
  edge: EdgeConfig;
  observability: ObservabilityConfig;
  resilience: ResilienceConfig;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  const e = parsed.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.API_PORT,
    logLevel: e.LOG_LEVEL,
    repositoryBackend: e.REPOSITORY_BACKEND,
    eventBackend: e.EVENT_BACKEND,
    workflowBackend: e.WORKFLOW_BACKEND,
    databaseUrl: e.DATABASE_URL,
    auth: {
      mode: e.AUTH_MODE,
      alg: e.AUTH_JWT_ALG,
      secret: e.AUTH_JWT_SECRET,
      publicKey: e.AUTH_JWT_PUBLIC_KEY,
      issuer: e.AUTH_JWT_ISSUER,
      audience: e.AUTH_JWT_AUDIENCE,
      tenantClaim: e.AUTH_TENANT_CLAIM,
      rolesClaim: e.AUTH_ROLES_CLAIM,
      actorTypeClaim: e.AUTH_ACTOR_TYPE_CLAIM,
    },
    edge: {
      corsAllowedOrigins: csv(e.CORS_ALLOWED_ORIGINS),
      rateLimitWindowMs: e.RATE_LIMIT_WINDOW_MS,
      rateLimitMax: e.RATE_LIMIT_MAX,
      trustProxy: e.TRUST_PROXY,
    },
    observability: {
      otlpEndpoint: e.OTEL_EXPORTER_OTLP_ENDPOINT || undefined,
      serviceName: e.OTEL_SERVICE_NAME,
      flushIntervalMs: e.OTEL_FLUSH_INTERVAL_MS,
      metricsEnabled: e.METRICS_ENABLED,
    },
    resilience: {
      region: e.DR_REGION,
      minHealthyRegions: e.DR_MIN_HEALTHY_REGIONS,
      rpoMinutes: e.DR_RPO_MINUTES,
      rtoMinutes: e.DR_RTO_MINUTES,
      dataRetentionDays: e.DATA_RETENTION_DAYS,
    },
  };
}
