import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { UnauthorizedError, type RequestContext, type Role } from '@relaygrid/contracts';
import type { AuthConfig } from '../config';
import { verifyJwt, type JwtClaims } from './jwt';

export interface AuthedRequest extends Request {
  ctx?: RequestContext;
  correlationId?: string;
}

/** Resolves a bearer token into an authenticated RequestContext, or throws 401. */
export type TokenVerifier = (authorization: string | undefined, correlationId: string) => RequestContext;

function bearer(authorization: string | undefined): string {
  if (!authorization?.startsWith('Bearer ')) {
    throw new UnauthorizedError('Missing bearer token');
  }
  return authorization.slice('Bearer '.length).trim();
}

const ACTOR_TYPES = new Set(['user', 'system', 'agent']);

/**
 * Build the token verifier for the configured auth mode (Workstream G0.2).
 *   - `jwt`  : real signature verification (HS256/RS256) via {@link verifyJwt},
 *              then claims → RequestContext. Tenant and roles come from the
 *              cryptographically-verified token, so they can no longer be forged.
 *   - `mock` : the legacy base64 token — permitted only outside production (the
 *              config layer rejects mock in prod) and kept for local/dev ergonomics.
 */
export function createTokenVerifier(auth: AuthConfig): TokenVerifier {
  if (auth.mode === 'mock') {
    return (authorization, correlationId) => decodeMockToken(authorization, correlationId);
  }
  return (authorization, correlationId) => {
    const claims = verifyJwt(bearer(authorization), {
      alg: auth.alg,
      secret: auth.secret,
      publicKey: auth.publicKey,
      issuer: auth.issuer,
      audience: auth.audience,
    });
    return claimsToContext(claims, auth, correlationId);
  };
}

function claimsToContext(claims: JwtClaims, auth: AuthConfig, correlationId: string): RequestContext {
  const userId = typeof claims.sub === 'string' ? claims.sub : undefined;
  const tenantId = claims[auth.tenantClaim];
  if (!userId) throw new UnauthorizedError('Token missing subject (sub)');
  if (typeof tenantId !== 'string' || tenantId.length === 0) {
    throw new UnauthorizedError(`Token missing tenant claim (${auth.tenantClaim})`);
  }
  const rawRoles = claims[auth.rolesClaim];
  const roles = (Array.isArray(rawRoles) ? rawRoles.filter((r): r is string => typeof r === 'string') : []) as Role[];
  const rawActor = claims[auth.actorTypeClaim];
  const actorType = typeof rawActor === 'string' && ACTOR_TYPES.has(rawActor)
    ? (rawActor as RequestContext['actorType'])
    : 'user';
  return { userId, tenantId, roles, correlationId, actorType };
}

/**
 * Legacy Phase 0 mock bearer token: base64url-encoded JSON `{ userId, tenantId,
 * roles }`. UNSIGNED and forgeable — retained only for `AUTH_MODE=mock` in
 * non-production environments (see §3.2). Real deployments use `AUTH_MODE=jwt`.
 */
export function decodeMockToken(authorization: string | undefined, correlationId: string): RequestContext {
  const raw = bearer(authorization);
  let parsed: { userId?: string; tenantId?: string; roles?: string[] };
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new UnauthorizedError('Malformed token');
  }
  if (!parsed.userId || !parsed.tenantId) {
    throw new UnauthorizedError('Token missing userId or tenantId');
  }
  return {
    userId: parsed.userId,
    tenantId: parsed.tenantId,
    roles: (parsed.roles ?? []) as Role[],
    correlationId,
    actorType: 'user',
  };
}

export function ensureCorrelationId(req: AuthedRequest): string {
  const header = req.header('x-correlation-id');
  const id = header && header.length > 0 ? header : randomUUID();
  req.correlationId = id;
  return id;
}
