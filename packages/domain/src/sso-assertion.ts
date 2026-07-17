import { createHmac, createVerify, timingSafeEqual } from 'node:crypto';
import { UnauthorizedError } from '@relaygrid/contracts';
import type { IdentityProviderConfig } from './enterprise-identity';

/**
 * SSO assertion signature verification (spec §8.2/§8.3 — the G0.2 follow-up).
 *
 * The JIT-provisioning path used to trust a caller-supplied `attributes` map,
 * so any holder of a `scim:provision` service token could mint a user with any
 * role by asserting arbitrary groups (the §3.2 forgeable-identity finding, at
 * the enterprise SSO seam). This module closes that: `jitProvision` now accepts
 * a *cryptographically signed assertion* and derives the subject, email, and
 * attributes from the VERIFIED payload only — an unsigned, wrong-key, tampered,
 * wrong-issuer, wrong-audience, or expired assertion is rejected.
 *
 * The assertion is a compact JWS (RFC 7515) — the modern normalized shape every
 * enterprise IdP / SSO broker (WorkOS, Auth0, Okta, Azure AD) emits: an OIDC
 * `id_token` natively, and a SAML connection's response normalized to a signed
 * JWT by the broker. Verification is dependency-free (node:crypto only) — the
 * same discipline as `apps/api/src/common/jwt.ts` (API auth) and the EDI webhook
 * HMAC in `integration.ts` — so the security-critical path carries no
 * third-party dependency surface.
 *
 *   - RS256/RS384/RS512 — IdP signing certificate / public key (PEM);
 *   - HS256 — shared-secret issuers and dev/test.
 *
 * Every failure mode throws `UnauthorizedError` → HTTP 401.
 */

export const ASSERTION_ALGS = ['RS256', 'RS384', 'RS512', 'HS256'] as const;
export type AssertionAlg = (typeof ASSERTION_ALGS)[number];

export function isAssertionAlg(v: string): v is AssertionAlg {
  return (ASSERTION_ALGS as readonly string[]).includes(v);
}

/** The verified identity extracted from a signature-checked assertion. */
export interface VerifiedAssertion {
  /** The IdP subject (`sub`) — the stable external user id. */
  subject: string;
  /** The verified email (`email` claim), lower-cased. */
  email: string;
  /**
   * Every non-reserved claim, coerced to the attribute shape the tenant's
   * attribute→role mappings consume (`rolesFromAssertion`). Only string and
   * string[] values survive; reserved JWT claims are excluded.
   */
  attributes: Record<string, string | string[]>;
  /** Raw verified claims, for auditing. */
  claims: Record<string, unknown>;
}

export interface VerifyAssertionOptions {
  /** Wall-clock "now" in milliseconds (injected for deterministic tests). */
  nowMs: number;
  /** Overrides / supplies the expected audience for this exchange. */
  audience?: string;
  /** Allowed clock skew in seconds (default 60). */
  clockToleranceSec?: number;
}

const RESERVED_CLAIMS = new Set(['iss', 'aud', 'exp', 'nbf', 'iat', 'jti', 'sub', 'email']);

function b64urlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

function constantTimeEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const RSA_DIGEST: Record<AssertionAlg, string> = {
  RS256: 'RSA-SHA256',
  RS384: 'RSA-SHA384',
  RS512: 'RSA-SHA512',
  HS256: 'sha256',
};

/**
 * Verify the compact-JWS signature against the configured trust material. Valid
 * iff ANY configured key verifies (supports key rotation — publish the new key
 * alongside the old, then retire the old). The algorithm is pinned to the
 * tenant's configured `signingAlg`, which defeats `alg:none` and the RS↔HS
 * confusion attack (a public key smuggled in as an HMAC secret).
 */
function verifySignature(
  config: IdentityProviderConfig,
  signingInput: string,
  signature: Buffer,
  headerAlg: string | undefined,
): void {
  const alg = config.signingAlg;
  if (headerAlg !== alg) {
    throw new UnauthorizedError(`Unexpected assertion algorithm ${headerAlg ?? 'none'}`);
  }
  if (config.signingKeys.length === 0) {
    throw new UnauthorizedError('No SSO signing key configured for tenant');
  }
  const anyValid = config.signingKeys.some((key) => {
    if (alg === 'HS256') {
      const expected = createHmac('sha256', key).update(signingInput).digest();
      return constantTimeEqual(signature, expected);
    }
    try {
      return createVerify(RSA_DIGEST[alg]).update(signingInput).verify(key, signature);
    } catch {
      // A malformed PEM in config must not authenticate anyone.
      return false;
    }
  });
  if (!anyValid) throw new UnauthorizedError('Assertion signature verification failed');
}

/** Coerce verified claims into the tenant attribute-mapping shape. */
function claimsToAttributes(claims: Record<string, unknown>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(claims)) {
    if (RESERVED_CLAIMS.has(key)) continue;
    if (typeof value === 'string') out[key] = value;
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = String(value);
    else if (Array.isArray(value)) {
      const strings = value.filter((v): v is string => typeof v === 'string');
      if (strings.length) out[key] = strings;
    }
  }
  return out;
}

/**
 * Verify a signed SSO assertion against a tenant's IdP config and return the
 * verified identity. Enforces, in order: three-part JWS shape → pinned algorithm
 * → signature → `iss` (must equal the configured issuer) → `aud` (when an
 * audience is configured/supplied) → `exp` (required — no unbounded assertions)
 * → `nbf`. Any breach throws `UnauthorizedError`.
 */
export function verifySsoAssertion(
  config: IdentityProviderConfig,
  assertion: string,
  opts: VerifyAssertionOptions,
): VerifiedAssertion {
  const parts = assertion.split('.');
  if (parts.length !== 3) throw new UnauthorizedError('Malformed assertion');
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  let header: { alg?: string };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(b64urlDecode(encodedHeader).toString('utf8'));
    claims = JSON.parse(b64urlDecode(encodedPayload).toString('utf8'));
  } catch {
    throw new UnauthorizedError('Malformed assertion');
  }

  verifySignature(config, signingInput, b64urlDecode(encodedSignature), header.alg);

  // Issuer must match the tenant's configured IdP — an assertion validly signed
  // by a *different* issuer's key (or another tenant's) is not accepted.
  if (typeof claims.iss !== 'string' || claims.iss !== config.issuer) {
    throw new UnauthorizedError('Assertion issuer mismatch');
  }

  const expectedAudience = opts.audience ?? config.audience;
  if (expectedAudience) {
    const aud = claims.aud;
    const audOk = Array.isArray(aud) ? aud.includes(expectedAudience) : aud === expectedAudience;
    if (!audOk) throw new UnauthorizedError('Assertion audience mismatch');
  }

  const tolerance = opts.clockToleranceSec ?? 60;
  const nowSec = Math.floor(opts.nowMs / 1000);
  if (typeof claims.exp !== 'number') throw new UnauthorizedError('Assertion missing exp');
  if (nowSec > claims.exp + tolerance) throw new UnauthorizedError('Assertion expired');
  if (typeof claims.nbf === 'number' && nowSec + tolerance < claims.nbf) {
    throw new UnauthorizedError('Assertion not yet valid');
  }

  if (typeof claims.sub !== 'string' || !claims.sub.trim()) {
    throw new UnauthorizedError('Assertion missing subject');
  }
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!email) throw new UnauthorizedError('Assertion missing email');

  return { subject: claims.sub, email, attributes: claimsToAttributes(claims), claims };
}

/**
 * Mint an HS256-signed assertion. This is the dev-login / test / smoke shape —
 * the byte-for-byte JWS the real IdP (or an SSO broker fronting SAML) delivers,
 * signed with a shared secret. Production RS256 assertions come from the IdP's
 * signing certificate; RelayGrid never mints those.
 */
export function signSsoAssertion(
  claims: Record<string, unknown>,
  opts: { secret: string; issuer: string; audience?: string; nowMs: number; expiresInSec?: number },
): string {
  const nowSec = Math.floor(opts.nowMs / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload: Record<string, unknown> = {
    iss: opts.issuer,
    iat: nowSec,
    exp: nowSec + (opts.expiresInSec ?? 300),
    ...(opts.audience ? { aud: opts.audience } : {}),
    ...claims,
  };
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const signingInput = `${b64(header)}.${b64(payload)}`;
  const signature = createHmac('sha256', opts.secret).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}
