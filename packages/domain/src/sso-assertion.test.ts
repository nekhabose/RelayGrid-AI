import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { UnauthorizedError } from '@relaygrid/contracts';
import { createIdpConfig, type IdentityProviderConfig } from './enterprise-identity';
import { signSsoAssertion, verifySsoAssertion } from './sso-assertion';

const NOW = Date.UTC(2026, 6, 15, 12, 0, 0);
const ISSUER = 'https://idp.acme.com';
const SECRET = 'shared-secret-shared-secret-0123456789';

function idp(overrides: Partial<Parameters<typeof createIdpConfig>[0]> = {}): IdentityProviderConfig {
  return createIdpConfig({
    tenantId: 't-1',
    protocol: 'oidc',
    issuer: ISSUER,
    signingAlg: 'HS256',
    signingKeys: [SECRET],
    now: new Date(NOW).toISOString(),
    ...overrides,
  });
}

describe('verifySsoAssertion (§8.3 signature verification)', () => {
  it('verifies an HS256-signed assertion and extracts subject/email/attributes', () => {
    const token = signSsoAssertion(
      { sub: 'user-9', email: 'Jo@ACME.com', groups: ['dispatch', 'ops'], department: 'freight' },
      { secret: SECRET, issuer: ISSUER, nowMs: NOW },
    );
    const v = verifySsoAssertion(idp(), token, { nowMs: NOW });
    expect(v.subject).toBe('user-9');
    expect(v.email).toBe('jo@acme.com');
    expect(v.attributes.groups).toEqual(['dispatch', 'ops']);
    expect(v.attributes.department).toBe('freight');
    // Reserved JWT claims are never surfaced as mapping attributes.
    expect(v.attributes.iss).toBeUndefined();
    expect(v.attributes.exp).toBeUndefined();
  });

  it('verifies an RS256 assertion against the IdP public key and rejects a wrong key', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ iss: ISSUER, sub: 'u', email: 'u@acme.com', exp: Math.floor(NOW / 1000) + 300 }),
    ).toString('base64url');
    const signingInput = `${header}.${payload}`;
    const sig = createSign('RSA-SHA256').update(signingInput).sign(privateKey).toString('base64url');
    const token = `${signingInput}.${sig}`;

    const config = idp({ signingAlg: 'RS256', signingKeys: [pem] });
    expect(verifySsoAssertion(config, token, { nowMs: NOW }).subject).toBe('u');

    const { publicKey: otherPub } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const wrong = idp({ signingAlg: 'RS256', signingKeys: [otherPub.export({ type: 'spki', format: 'pem' }).toString()] });
    expect(() => verifySsoAssertion(wrong, token, { nowMs: NOW })).toThrow(UnauthorizedError);
  });

  it('pins the algorithm — an HS256 token is rejected under an RS256 config (confusion attack)', () => {
    // Attacker signs HS256 using the RSA *public* key bytes as the HMAC secret.
    const pub = '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----';
    const token = signSsoAssertion({ sub: 'u', email: 'u@acme.com' }, { secret: pub, issuer: ISSUER, nowMs: NOW });
    const config = idp({ signingAlg: 'RS256', signingKeys: [pub] });
    expect(() => verifySsoAssertion(config, token, { nowMs: NOW })).toThrow(/algorithm/i);
  });

  it('rejects unsigned/malformed, wrong-issuer, wrong-audience, expired, and no-key cases', () => {
    const base = { sub: 'u', email: 'u@acme.com' };
    // Malformed (two parts).
    expect(() => verifySsoAssertion(idp(), 'a.b', { nowMs: NOW })).toThrow(UnauthorizedError);
    // Wrong issuer.
    expect(() =>
      verifySsoAssertion(idp(), signSsoAssertion(base, { secret: SECRET, issuer: 'https://evil', nowMs: NOW }), { nowMs: NOW }),
    ).toThrow(/issuer/i);
    // Audience required by config but absent/mismatched.
    expect(() =>
      verifySsoAssertion(idp({ audience: 'relaygrid' }), signSsoAssertion(base, { secret: SECRET, issuer: ISSUER, nowMs: NOW }), { nowMs: NOW }),
    ).toThrow(/audience/i);
    // Expired.
    expect(() =>
      verifySsoAssertion(idp(), signSsoAssertion(base, { secret: SECRET, issuer: ISSUER, nowMs: NOW, expiresInSec: 60 }), {
        nowMs: NOW + 3_600_000,
      }),
    ).toThrow(/expired/i);
    // No signing key configured ⇒ fail closed.
    expect(() =>
      verifySsoAssertion(idp({ signingKeys: [] }), signSsoAssertion(base, { secret: SECRET, issuer: ISSUER, nowMs: NOW }), { nowMs: NOW }),
    ).toThrow(/signing key/i);
  });

  it('accepts a configured audience and honours key rotation (any configured key verifies)', () => {
    const token = signSsoAssertion(
      { sub: 'u', email: 'u@acme.com', aud: 'relaygrid' },
      { secret: 'new-key-new-key-new-key-0123456789', issuer: ISSUER, nowMs: NOW, audience: 'relaygrid' },
    );
    const config = idp({ audience: 'relaygrid', signingKeys: ['old-key-old-key-old-key-0123456789', 'new-key-new-key-new-key-0123456789'] });
    expect(verifySsoAssertion(config, token, { nowMs: NOW }).subject).toBe('u');
  });

  it('rejects an assertion missing a subject or email', () => {
    expect(() =>
      verifySsoAssertion(idp(), signSsoAssertion({ email: 'u@acme.com' }, { secret: SECRET, issuer: ISSUER, nowMs: NOW }), { nowMs: NOW }),
    ).toThrow(/subject/i);
    expect(() =>
      verifySsoAssertion(idp(), signSsoAssertion({ sub: 'u' }, { secret: SECRET, issuer: ISSUER, nowMs: NOW }), { nowMs: NOW }),
    ).toThrow(/email/i);
  });
});
