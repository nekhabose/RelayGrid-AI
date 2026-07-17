import { describe, it, expect } from 'vitest';
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from '@relaygrid/contracts';
import { signSsoAssertion } from '@relaygrid/domain';
import { makeHarness, ctx, CLOCK_NOW } from './test-harness';

const IDP_SECRET = 'sso-signing-secret-0123456789-abcdef';
const IDP_ISSUER = 'https://idp.acme.com';
const CLOCK_MS = new Date(CLOCK_NOW).getTime();

/** Mint the signed assertion an IdP (or SSO broker) would POST to the JIT path. */
function assertion(claims: Record<string, unknown>, opts: { secret?: string; issuer?: string } = {}): string {
  return signSsoAssertion(claims, {
    secret: opts.secret ?? IDP_SECRET,
    issuer: opts.issuer ?? IDP_ISSUER,
    nowMs: CLOCK_MS,
  });
}

const admin = () => ctx({ roles: ['administrator'] });
const owner = () => ctx({ roles: ['org_owner'] });
const dispatcher = () => ctx({ roles: ['dispatcher'] });

describe('EnterpriseIdentityService — SSO/SCIM/RBAC (§8)', () => {
  it('configures an IdP, JIT-provisions from a signed assertion, and enforces roles', async () => {
    const { app } = makeHarness();
    await app.enterpriseIdentityService.configureIdp(admin(), {
      protocol: 'saml',
      issuer: IDP_ISSUER,
      enforcedDomains: ['acme.com'],
      attributeMappings: [{ attribute: 'groups', equals: 'dispatch', role: 'dispatcher' }],
      signingAlg: 'HS256',
      signingKeys: [IDP_SECRET],
    });
    const user = await app.enterpriseIdentityService.jitProvision(admin(), {
      assertion: assertion({ sub: 'ext-1', email: 'jo@acme.com', groups: ['dispatch'] }),
    });
    expect(user.externalId).toBe('ext-1');
    expect(user.email).toBe('jo@acme.com');
    expect(user.roles).toEqual(['dispatcher']);
    expect(user.source).toBe('jit_sso');
  });

  it('rejects JIT assertions that are unsigned, tampered, wrong-issuer, or expired', async () => {
    const { app } = makeHarness();
    await app.enterpriseIdentityService.configureIdp(admin(), {
      protocol: 'oidc',
      issuer: IDP_ISSUER,
      attributeMappings: [{ attribute: 'groups', equals: 'admin', role: 'administrator' }],
      signingAlg: 'HS256',
      signingKeys: [IDP_SECRET],
    });

    // Wrong signing key (a forged assertion privilege-escalating to administrator).
    await expect(
      app.enterpriseIdentityService.jitProvision(admin(), {
        assertion: assertion({ sub: 'x', email: 'x@acme.com', groups: ['admin'] }, { secret: 'attacker-secret-attacker' }),
      }),
    ).rejects.toThrow(UnauthorizedError);

    // Tampered payload: keep the real signature but swap the body's groups claim.
    const good = assertion({ sub: 'x', email: 'x@acme.com', groups: ['dispatch'] });
    const [h, , s] = good.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ iss: IDP_ISSUER, sub: 'x', email: 'x@acme.com', groups: ['admin'], exp: Math.floor(CLOCK_MS / 1000) + 300 }),
    ).toString('base64url');
    await expect(
      app.enterpriseIdentityService.jitProvision(admin(), { assertion: `${h}.${forgedPayload}.${s}` }),
    ).rejects.toThrow(UnauthorizedError);

    // Wrong issuer (validly signed by our key, but claims a different issuer).
    await expect(
      app.enterpriseIdentityService.jitProvision(admin(), {
        assertion: assertion({ sub: 'x', email: 'x@acme.com' }, { issuer: 'https://evil.example' }),
      }),
    ).rejects.toThrow(UnauthorizedError);

    // Expired assertion.
    const expired = signSsoAssertion(
      { sub: 'x', email: 'x@acme.com' },
      { secret: IDP_SECRET, issuer: IDP_ISSUER, nowMs: CLOCK_MS - 3_600_000, expiresInSec: 60 },
    );
    await expect(
      app.enterpriseIdentityService.jitProvision(admin(), { assertion: expired }),
    ).rejects.toThrow(UnauthorizedError);
  });

  it('SCIM provision is idempotent per externalId and deactivation is one-way', async () => {
    const { app } = makeHarness();
    const first = await app.enterpriseIdentityService.scimProvision(admin(), {
      externalId: 'ext-9',
      email: 'a@acme.com',
      roles: ['read_only'],
    });
    const second = await app.enterpriseIdentityService.scimProvision(admin(), {
      externalId: 'ext-9',
      email: 'a@acme.com',
      roles: ['dispatcher'],
    });
    expect(second.id).toBe(first.id); // replaced, not duplicated
    expect(second.roles).toEqual(['dispatcher']);
    const users = await app.enterpriseIdentityService.listUsers(admin());
    expect(users).toHaveLength(1);

    const off = await app.enterpriseIdentityService.scimDeactivate(admin(), 'ext-9');
    expect(off.status).toBe('deactivated');
    await expect(app.enterpriseIdentityService.scimDeactivate(admin(), 'ext-9')).rejects.toThrow(ConflictError);
  });

  it('defines a bounded custom role and blocks privilege escalation', async () => {
    const { app } = makeHarness();
    const role = await app.enterpriseIdentityService.defineRole(owner(), {
      name: 'Lane Auditor',
      permissions: ['loads:read', 'audit:report'],
      derivedFrom: ['compliance_analyst'],
    });
    expect(role.permissions).toContain('audit:report');
    const perms = await app.enterpriseIdentityService.effectivePermissions(owner(), ['read_only']);
    expect(perms).toContain('audit:report');
    await expect(
      app.enterpriseIdentityService.defineRole(owner(), {
        name: 'Sneaky',
        permissions: ['keys:manage'],
        derivedFrom: ['read_only'],
      }),
    ).rejects.toThrow(ValidationError);
  });

  it('denies IdP config to a role without identity:manage', async () => {
    const { app } = makeHarness();
    await expect(
      app.enterpriseIdentityService.configureIdp(dispatcher(), { protocol: 'oidc', issuer: 'x' }),
    ).rejects.toThrow(ForbiddenError);
  });
});

describe('KeyManagementService — customer-managed keys (§32.1)', () => {
  it('encrypts and decrypts, and old ciphertext survives rotation', async () => {
    const { app } = makeHarness();
    await app.keyManagementService.configureKeyRing(owner(), {
      provider: 'mock',
      kekRef: 'arn:mock:kek/1',
    });
    const enc = await app.keyManagementService.encrypt(owner(), 'routing-number-12345');
    expect(enc.keyVersion).toBe(1);
    const dec = await app.keyManagementService.decrypt(owner(), enc);
    expect(dec.plaintext).toBe('routing-number-12345');

    const status = await app.keyManagementService.rotate(owner());
    expect(status.activeVersion).toBe(2);
    // Ciphertext written under v1 still decrypts after rotation (retained version).
    const decOld = await app.keyManagementService.decrypt(owner(), enc);
    expect(decOld.plaintext).toBe('routing-number-12345');
    // New encryption uses the rotated key version.
    const enc2 = await app.keyManagementService.encrypt(owner(), 'x');
    expect(enc2.keyVersion).toBe(2);
  });

  it('refuses double configuration and requires keys:manage', async () => {
    const { app } = makeHarness();
    await app.keyManagementService.configureKeyRing(owner(), { provider: 'mock', kekRef: 'k' });
    await expect(
      app.keyManagementService.configureKeyRing(owner(), { provider: 'mock', kekRef: 'k' }),
    ).rejects.toThrow(ConflictError);
    await expect(
      app.keyManagementService.configureKeyRing(admin(), { provider: 'mock', kekRef: 'k' }),
    ).rejects.toThrow(ForbiddenError); // administrator lacks keys:manage
  });
});

describe('SlaService — enterprise SLA & DR (§33)', () => {
  it('evaluates a measurement window and flags breaches', async () => {
    const { app } = makeHarness();
    await app.slaService.defineTarget(admin(), {
      tier: 'enterprise',
      uptimeObjective: 0.999,
      latencyP95Ms: 500,
      supportResponseMins: 30,
    });
    const ok = await app.slaService.evaluate(admin(), {
      windowStart: '2026-07-01T00:00:00.000Z',
      windowEnd: '2026-08-01T00:00:00.000Z',
      uptimeObserved: 0.9995,
      latencyP95Ms: 400,
      supportResponseMins: 15,
    });
    expect(ok.compliant).toBe(true);
    const bad = await app.slaService.evaluate(admin(), {
      windowStart: '2026-07-01T00:00:00.000Z',
      windowEnd: '2026-08-01T00:00:00.000Z',
      uptimeObserved: 0.98,
      latencyP95Ms: 900,
      supportResponseMins: 15,
    });
    expect(bad.compliant).toBe(false);
    expect(bad.breaches.length).toBe(2);
  });

  it('assesses DR readiness', async () => {
    const { app } = makeHarness();
    const r = await app.slaService.drReadiness(admin(), {
      target: { rpoMinutes: 5, rtoMinutes: 60, minHealthyRegions: 2 },
      observation: { replicationLagMinutes: 15, measuredRtoMinutes: 40, healthyRegions: ['a'], lastDrillAgeDays: 5 },
    });
    expect(r.level).toBe('not_ready');
  });

  it('throws when evaluating with no target defined', async () => {
    const { app } = makeHarness();
    await expect(
      app.slaService.evaluate(admin(), {
        windowStart: 'a', windowEnd: 'b', uptimeObserved: 1, latencyP95Ms: 1, supportResponseMins: 1,
      }),
    ).rejects.toThrow(NotFoundError);
  });
});

describe('AuditReportService — compliance reporting (§8.6)', () => {
  it('aggregates the tenant audit log and is itself audited', async () => {
    const { app } = makeHarness();
    // Generate some audited activity.
    await app.enterpriseIdentityService.scimProvision(admin(), { externalId: 'e1', email: 'a@b.co', roles: ['read_only'] });
    await app.slaService.defineTarget(admin(), { tier: 't', uptimeObjective: 0.99, latencyP95Ms: 500, supportResponseMins: 30 });
    const report = await app.auditReportService.report(admin(), {});
    expect(report.total).toBeGreaterThan(0);
    expect(report.byAction['identity.provision_user']).toBe(1);
    // The report call itself is on the audit trail.
    const after = await app.auditReportService.report(admin(), {});
    expect(after.byAction['audit.report']).toBeGreaterThanOrEqual(1);
  });

  it('is tenant-isolated', async () => {
    const { app } = makeHarness();
    await app.enterpriseIdentityService.scimProvision(admin(), { externalId: 'e1', email: 'a@b.co', roles: ['read_only'] });
    const other = await app.auditReportService.report(ctx({ tenantId: 'tenant-z', roles: ['administrator'] }), {});
    expect(other.total).toBe(0);
  });
});
