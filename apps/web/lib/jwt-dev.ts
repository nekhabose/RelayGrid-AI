import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Role } from '@relaygrid/contracts';

/**
 * Dependency-free HS256 JWT mint + decode for the console's DEV login
 * (Workstream G3.1). Server-only (uses node:crypto).
 *
 * The minted token is byte-for-byte the shape the API's `verifyJwt`
 * (apps/api/src/common/jwt.ts) accepts — pinned `alg:HS256`, `sub`, the
 * configured tenant/roles claims, and `iat`/`exp`. In production the console
 * does not mint tokens; the IdP issues them and this module is only used to
 * *decode* (never trust) the claims for role-aware rendering — the API remains
 * the sole cryptographic authority.
 */

export interface DevTokenClaims {
  sub: string;
  tenant_id: string;
  roles: Role[];
  actor_type?: 'user' | 'system' | 'agent';
}

export interface DecodedClaims {
  sub: string;
  tenantId: string;
  roles: Role[];
  actorType: string;
  exp?: number;
  iat?: number;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** Mint a signed HS256 JWT for a dev persona. */
export function mintDevToken(claims: DevTokenClaims, secret: string, ttlSeconds: number): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    sub: claims.sub,
    tenant_id: claims.tenant_id,
    roles: claims.roles,
    actor_type: claims.actor_type ?? 'user',
    iat: now,
    exp: now + ttlSeconds,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = createHmac('sha256', secret).update(signingInput).digest();
  return `${signingInput}.${b64url(sig)}`;
}

/**
 * Decode a JWT payload WITHOUT verifying the signature — for role-aware UI only.
 * The API is the enforcement point; a tampered token still fails there with 401.
 * Returns null on any structural problem so callers treat it as "no session".
 */
export function decodeClaims(token: string): DecodedClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    const sub = payload.sub;
    const tenantId = payload.tenant_id;
    if (typeof sub !== 'string' || typeof tenantId !== 'string') return null;
    const roles = Array.isArray(payload.roles) ? payload.roles.filter((r): r is Role => typeof r === 'string') : [];
    return {
      sub,
      tenantId,
      roles,
      actorType: typeof payload.actor_type === 'string' ? payload.actor_type : 'user',
      exp: typeof payload.exp === 'number' ? payload.exp : undefined,
      iat: typeof payload.iat === 'number' ? payload.iat : undefined,
    };
  } catch {
    return null;
  }
}

/** True iff the (decoded) token carries an `exp` in the past. */
export function isExpired(claims: DecodedClaims, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  return typeof claims.exp === 'number' && nowSeconds > claims.exp;
}

/** Verify an HS256 signature (used only to sanity-check the console's own mints). */
export function verifyHs256(token: string, secret: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const expected = createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest();
  const actual = Buffer.from(parts[2]!, 'base64url');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
