import type { NextFunction, Request, Response } from 'express';
import type { EdgeConfig } from '../config';

/**
 * Edge hardening middleware (Workstream G0.3), implemented with zero third-party
 * dependencies so the security path is auditable end-to-end.
 */

/**
 * Sets the standard security response headers (the helmet-equivalent essentials
 * for a JSON API). A strict `default-src 'none'` CSP plus `frame-ancestors
 * 'none'` is appropriate because the API serves data, never HTML.
 */
export function securityHeaders() {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    res.removeHeader('X-Powered-By');
    next();
  };
}

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * Fixed-window, per-client rate limiter. In-memory here (single-instance / dev);
 * the production topology backs the same window with Redis so the limit is shared
 * across replicas (spec §35, wired in G4). Public health probes are exempt so
 * liveness/readiness checks are never throttled.
 */
export function rateLimiter(config: EdgeConfig) {
  const buckets = new Map<string, Bucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path === '/health' || req.path.startsWith('/health/')) {
      next();
      return;
    }
    const now = Date.now();
    const key = req.ip ?? 'unknown';
    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + config.rateLimitWindowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const remaining = Math.max(0, config.rateLimitMax - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(config.rateLimitMax));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > config.rateLimitMax) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: 'rate_limited', retryAfterSeconds: retryAfter });
      return;
    }
    next();
  };
}

/**
 * CORS options derived from the configured allowlist. An empty allowlist means
 * "no cross-origin browser access" (same-origin only) — the safe default for a
 * backend API; set CORS_ALLOWED_ORIGINS to enable specific web origins.
 */
export function corsOptions(config: EdgeConfig) {
  return {
    origin: config.corsAllowedOrigins.length > 0 ? config.corsAllowedOrigins : false,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['authorization', 'content-type', 'idempotency-key', 'x-correlation-id', 'x-tenant-id'],
    maxAge: 600,
  };
}
