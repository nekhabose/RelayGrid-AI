import { createHmac, createVerify, timingSafeEqual } from 'node:crypto';
import { UnauthorizedError } from '@relaygrid/contracts';

/**
 * Dependency-free JWT (JWS compact) verification — Workstream G0.2. Replaces the
 * unsigned, forgeable mock token (§3.2) with real cryptographic signature
 * verification. Supports:
 *   - HS256 (shared secret) — service-to-service tokens and self-hosted issuers;
 *   - RS256 (PEM public key) — SSO/OIDC providers (WorkOS/Auth0) whose signing
 *     key is configured as a PEM. (JWKS fetch is a thin future extension: fetch
 *     the JWKS, select by `kid`, convert to PEM, then call verifyJwt.)
 *
 * Uses only node:crypto so the security-critical path has no third-party
 * dependency surface. Every failure mode throws UnauthorizedError → HTTP 401.
 */

export type JwtAlg = 'HS256' | 'RS256';

export interface JwtVerifyOptions {
  alg: JwtAlg;
  /** HS256 shared secret. */
  secret?: string;
  /** RS256 verification public key (PEM). */
  publicKey?: string;
  /** Required `iss` claim, if set. */
  issuer?: string;
  /** Required `aud` claim (matches a string or an entry in an array), if set. */
  audience?: string;
  /** Allowed clock skew in seconds (default 60). */
  clockToleranceSec?: number;
}

export type JwtClaims = Record<string, unknown> & {
  sub?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  iat?: number;
};

function b64urlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

function constantTimeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function verifyJwt(token: string, opts: JwtVerifyOptions): JwtClaims {
  const parts = token.split('.');
  if (parts.length !== 3) throw new UnauthorizedError('Malformed token');
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  let header: { alg?: string; typ?: string };
  let claims: JwtClaims;
  try {
    header = JSON.parse(b64urlDecode(encodedHeader).toString('utf8'));
    claims = JSON.parse(b64urlDecode(encodedPayload).toString('utf8'));
  } catch {
    throw new UnauthorizedError('Malformed token');
  }

  if (header.alg !== opts.alg) {
    // Pinning the algorithm defeats "alg: none" and RS/HS confusion attacks.
    throw new UnauthorizedError(`Unexpected token algorithm ${header.alg}`);
  }

  const signature = b64urlDecode(encodedSignature);
  let valid = false;
  if (opts.alg === 'HS256') {
    if (!opts.secret) throw new UnauthorizedError('HS256 verification key not configured');
    const expected = createHmac('sha256', opts.secret).update(signingInput).digest();
    valid = constantTimeEqual(signature, expected);
  } else {
    if (!opts.publicKey) throw new UnauthorizedError('RS256 verification key not configured');
    valid = createVerify('RSA-SHA256').update(signingInput).verify(opts.publicKey, signature);
  }
  if (!valid) throw new UnauthorizedError('Invalid token signature');

  const now = Math.floor(Date.now() / 1000);
  const skew = opts.clockToleranceSec ?? 60;
  if (typeof claims.exp === 'number' && now > claims.exp + skew) {
    throw new UnauthorizedError('Token expired');
  }
  if (typeof claims.nbf === 'number' && now + skew < claims.nbf) {
    throw new UnauthorizedError('Token not yet valid');
  }
  if (opts.issuer && claims.iss !== opts.issuer) {
    throw new UnauthorizedError('Token issuer mismatch');
  }
  if (opts.audience) {
    const aud = claims.aud;
    const ok = Array.isArray(aud) ? aud.includes(opts.audience) : aud === opts.audience;
    if (!ok) throw new UnauthorizedError('Token audience mismatch');
  }
  return claims;
}
