import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { UnauthorizedError, type RequestContext, type Role } from '@relaygrid/contracts';

export interface AuthedRequest extends Request {
  ctx?: RequestContext;
  correlationId?: string;
}

/**
 * Phase 0 mock bearer token: base64url-encoded JSON `{ userId, tenantId, roles }`.
 * Replace with WorkOS/Auth0 JWT verification in Phase 0.2 hardening — the rest of
 * the stack only consumes the resulting RequestContext, so nothing downstream
 * changes.
 */
export function decodeMockToken(authorization: string | undefined, correlationId: string): RequestContext {
  if (!authorization?.startsWith('Bearer ')) {
    throw new UnauthorizedError('Missing bearer token');
  }
  const raw = authorization.slice('Bearer '.length).trim();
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
