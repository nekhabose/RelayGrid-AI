import { createHmac } from 'node:crypto';

/**
 * HS256 token minting (Workstream G0.2). Used to issue short-lived
 * service-to-service tokens (worker → API and API → worker) and by the smoke /
 * edge tests. Human end-user tokens come from the external IdP (WorkOS/Auth0);
 * this mints only first-party tokens signed with the shared HS256 secret.
 */

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

export interface SignOptions {
  secret: string;
  /** Token lifetime in seconds (default 300 — short-lived for S2S). */
  expiresInSec?: number;
  issuer?: string;
  audience?: string;
  /** Seconds since epoch "now"; injectable for deterministic tests. */
  nowSec?: number;
}

export function signJwt(claims: Record<string, unknown>, opts: SignOptions): string {
  const now = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload: Record<string, unknown> = {
    iat: now,
    exp: now + (opts.expiresInSec ?? 300),
    ...(opts.issuer ? { iss: opts.issuer } : {}),
    ...(opts.audience ? { aud: opts.audience } : {}),
    ...claims,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signature = createHmac('sha256', opts.secret).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

/**
 * Mint a first-party service token for internal callers (e.g. the workflow
 * worker calling back into the API). `actor_type: 'system'` maps to a system
 * RequestContext; the granted roles must exist in the RBAC map.
 */
export function mintServiceToken(params: {
  secret: string;
  subject: string;
  tenantId: string;
  roles: string[];
  tenantClaim?: string;
  rolesClaim?: string;
  expiresInSec?: number;
  issuer?: string;
  audience?: string;
}): string {
  return signJwt(
    {
      sub: params.subject,
      [params.tenantClaim ?? 'tenant_id']: params.tenantId,
      [params.rolesClaim ?? 'roles']: params.roles,
      actor_type: 'system',
    },
    {
      secret: params.secret,
      expiresInSec: params.expiresInSec ?? 300,
      issuer: params.issuer,
      audience: params.audience,
    },
  );
}
