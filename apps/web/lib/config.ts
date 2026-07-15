/**
 * Web console configuration (Phase G3). Server-only. All values are read from
 * the environment so the same build runs against a local API, a preview API, or
 * production. Defaults line up with `scripts/smoke.sh` and `.env.example` so
 * `pnpm dev:api` + `pnpm --filter @relaygrid/web dev` works with zero config.
 */

export interface WebConfig {
  /** Base URL of the RelayGrid API the console talks to. */
  apiBaseUrl: string;
  /** Name of the httpOnly session cookie holding the bearer token. */
  sessionCookie: string;
  /**
   * Dev login. When enabled the login screen mints a signed HS256 JWT for a
   * chosen persona (mirrors smoke.sh) — the honest local stand-in for the real
   * IdP (WorkOS/Auth0) redirect that issues the same RS256/HS256 token in prod.
   */
  devLoginEnabled: boolean;
  /** HS256 secret used to mint dev tokens; MUST equal the API's AUTH_JWT_SECRET. */
  devJwtSecret: string;
  /** Default tenant a persona is minted into (a UUID so RLS-backed Postgres works). */
  defaultTenantId: string;
  /** Token lifetime in seconds. */
  tokenTtlSeconds: number;
  nodeEnv: string;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value === 'true' || value === '1';
}

export function loadWebConfig(env: NodeJS.ProcessEnv = process.env): WebConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  // Dev login is on by default outside production; a deployed console turns it
  // off and wires the IdP redirect instead.
  const devLoginEnabled = bool(env.WEB_DEV_LOGIN, nodeEnv !== 'production');
  return {
    apiBaseUrl: (env.API_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
    sessionCookie: env.WEB_SESSION_COOKIE ?? 'rg_session',
    devLoginEnabled,
    devJwtSecret: env.WEB_DEV_JWT_SECRET ?? env.AUTH_JWT_SECRET ?? 'relaygrid-dev-secret-change-me-01234567',
    defaultTenantId: env.WEB_DEFAULT_TENANT_ID ?? '11111111-1111-1111-1111-111111111111',
    tokenTtlSeconds: Number(env.WEB_TOKEN_TTL_SECONDS ?? 3600),
    nodeEnv,
  };
}
