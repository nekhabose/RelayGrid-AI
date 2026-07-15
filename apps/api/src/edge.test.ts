import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedError } from '@relaygrid/contracts';
import { verifyJwt } from './common/jwt';
import { signJwt } from './common/mint-token';
import { createTokenVerifier } from './common/request-context';
import { corsOptions, rateLimiter, securityHeaders } from './common/security';
import type { AuthConfig, EdgeConfig } from './config';

/**
 * Unit coverage for the G0.2 auth path and the G0.3 edge middleware. The full
 * HTTP flow (401/403/201, headers, rate-limit, CORS over the wire) is exercised
 * by scripts/smoke.sh against the compiled server — booting Nest inside vitest is
 * avoided because vite's transform does not emit the decorator metadata Nest DI
 * relies on.
 */

const SECRET = 'edge-test-secret-at-least-16-chars';

describe('JWT verification (G0.2)', () => {
  it('accepts a correctly-signed HS256 token and returns its claims', () => {
    const token = signJwt({ sub: 'u1', tenant_id: 't1', roles: ['dispatcher'] }, { secret: SECRET });
    const claims = verifyJwt(token, { alg: 'HS256', secret: SECRET });
    expect(claims.sub).toBe('u1');
    expect(claims.tenant_id).toBe('t1');
  });

  it('rejects a token signed with a different secret (forgery)', () => {
    const forged = signJwt({ sub: 'attacker', tenant_id: 't1' }, { secret: 'a-totally-different-secret' });
    expect(() => verifyJwt(forged, { alg: 'HS256', secret: SECRET })).toThrow(UnauthorizedError);
  });

  it('rejects an unsigned / malformed token', () => {
    const legacy = Buffer.from(JSON.stringify({ userId: 'x', tenantId: 't1' })).toString('base64url');
    expect(() => verifyJwt(legacy, { alg: 'HS256', secret: SECRET })).toThrow(UnauthorizedError);
  });

  it('pins the algorithm (defeats alg:none / RS-HS confusion)', () => {
    const token = signJwt({ sub: 'u1', tenant_id: 't1' }, { secret: SECRET });
    expect(() => verifyJwt(token, { alg: 'RS256', publicKey: 'x' })).toThrow(UnauthorizedError);
  });

  it('rejects an expired token', () => {
    const token = signJwt({ sub: 'u1', tenant_id: 't1' }, { secret: SECRET, expiresInSec: -3600, nowSec: 1_000_000 });
    expect(() => verifyJwt(token, { alg: 'HS256', secret: SECRET })).toThrow(/expired/i);
  });

  it('enforces issuer and audience when configured', () => {
    const token = signJwt({ sub: 'u1', tenant_id: 't1' }, { secret: SECRET, issuer: 'iss-a', audience: 'aud-a' });
    expect(verifyJwt(token, { alg: 'HS256', secret: SECRET, issuer: 'iss-a', audience: 'aud-a' }).sub).toBe('u1');
    expect(() => verifyJwt(token, { alg: 'HS256', secret: SECRET, issuer: 'other' })).toThrow(UnauthorizedError);
    expect(() => verifyJwt(token, { alg: 'HS256', secret: SECRET, audience: 'other' })).toThrow(UnauthorizedError);
  });
});

describe('token verifier → RequestContext (G0.2)', () => {
  const auth: AuthConfig = {
    mode: 'jwt',
    alg: 'HS256',
    secret: SECRET,
    tenantClaim: 'tenant_id',
    rolesClaim: 'roles',
    actorTypeClaim: 'actor_type',
  };

  it('maps verified claims to a RequestContext', () => {
    const verify = createTokenVerifier(auth);
    const token = signJwt({ sub: 'u1', tenant_id: 't1', roles: ['dispatcher'] }, { secret: SECRET });
    const ctx = verify(`Bearer ${token}`, 'corr-1');
    expect(ctx).toMatchObject({ userId: 'u1', tenantId: 't1', roles: ['dispatcher'], actorType: 'user' });
  });

  it('rejects a missing tenant claim', () => {
    const verify = createTokenVerifier(auth);
    const token = signJwt({ sub: 'u1' }, { secret: SECRET });
    expect(() => verify(`Bearer ${token}`, 'corr-1')).toThrow(UnauthorizedError);
  });

  it('rejects a forged token end-to-end', () => {
    const verify = createTokenVerifier(auth);
    const forged = signJwt({ sub: 'x', tenant_id: 't1' }, { secret: 'wrong-secret-wrong-secret' });
    expect(() => verify(`Bearer ${forged}`, 'corr-1')).toThrow(UnauthorizedError);
  });
});

const edge: EdgeConfig = {
  corsAllowedOrigins: ['https://app.relaygrid.test'],
  rateLimitWindowMs: 60_000,
  rateLimitMax: 2,
  trustProxy: false,
};

function resStub() {
  const headers: Record<string, string> = {};
  return {
    headers,
    statusCode: 200,
    body: undefined as unknown,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    removeHeader(k: string) {
      delete headers[k.toLowerCase()];
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(obj: unknown) {
      this.body = obj;
      return this;
    },
  };
}

describe('security headers (G0.3)', () => {
  it('sets the standard hardening headers and strips X-Powered-By', () => {
    const res = resStub();
    res.setHeader('X-Powered-By', 'Express');
    const next = vi.fn();
    securityHeaders()({} as never, res as never, next);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['strict-transport-security']).toContain('max-age=');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(next).toHaveBeenCalledOnce();
  });
});

describe('rate limiter (G0.3)', () => {
  it('allows up to the max then returns 429', () => {
    const limit = rateLimiter(edge);
    const req = { path: '/v1/ping', ip: '9.9.9.9' } as never;
    const call = () => {
      const res = resStub();
      const next = vi.fn();
      limit(req, res as never, next);
      return { res, blocked: !next.mock.calls.length };
    };
    expect(call().blocked).toBe(false); // 1
    expect(call().blocked).toBe(false); // 2
    const third = call(); // 3 → over max
    expect(third.blocked).toBe(true);
    expect(third.res.statusCode).toBe(429);
    expect((third.res.body as { error: string }).error).toBe('rate_limited');
  });

  it('exempts health probes', () => {
    const limit = rateLimiter({ ...edge, rateLimitMax: 1 });
    const req = { path: '/health', ip: '9.9.9.9' } as never;
    for (let i = 0; i < 5; i += 1) {
      const res = resStub();
      const next = vi.fn();
      limit(req, res as never, next);
      expect(next).toHaveBeenCalledOnce();
    }
  });
});

describe('CORS options (G0.3)', () => {
  it('uses the allowlist and disables CORS when empty', () => {
    expect(corsOptions(edge).origin).toEqual(['https://app.relaygrid.test']);
    expect(corsOptions({ ...edge, corsAllowedOrigins: [] }).origin).toBe(false);
  });
});
