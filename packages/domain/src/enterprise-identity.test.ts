import { describe, it, expect } from 'vitest';
import { ConflictError, ValidationError } from '@relaygrid/contracts';
import {
  createCustomRole,
  createIdpConfig,
  isSsoEnforced,
  provisionUser,
  replaceUser,
  resolveEffectivePermissions,
  rolesFromAssertion,
  setUserActive,
  updateIdpConfig,
} from './enterprise-identity';

const NOW = '2026-07-15T00:00:00.000Z';

describe('IdP config + JIT provisioning (§8.1–8.3)', () => {
  const config = () =>
    createIdpConfig({
      tenantId: 't1',
      protocol: 'saml',
      issuer: 'https://idp.example.com',
      enforcedDomains: ['@Acme.com', 'acme.com', 'partner.io'],
      defaultRole: 'read_only',
      attributeMappings: [
        { attribute: 'groups', equals: 'dispatch', role: 'dispatcher' },
        { attribute: 'groups', equals: 'ops-mgmt', role: 'operations_manager' },
      ],
      now: NOW,
    });

  it('normalizes + dedupes enforced domains and forces SSO for them', () => {
    const c = config();
    expect(c.enforcedDomains).toEqual(['acme.com', 'partner.io']);
    expect(isSsoEnforced(c, 'jo@acme.com')).toBe(true);
    expect(isSsoEnforced(c, 'jo@ACME.com')).toBe(true);
    expect(isSsoEnforced(c, 'jo@gmail.com')).toBe(false);
    expect(isSsoEnforced(c, 'not-an-email')).toBe(false);
  });

  it('maps multi-valued assertion attributes to roles', () => {
    const c = config();
    expect(rolesFromAssertion(c, { groups: ['DISPATCH', 'random'] })).toEqual(['dispatcher']);
    expect(rolesFromAssertion(c, { groups: 'ops-mgmt' })).toEqual(['operations_manager']);
  });

  it('falls back to the least-privilege default role when nothing matches', () => {
    const c = config();
    expect(rolesFromAssertion(c, { groups: 'nobody' })).toEqual(['read_only']);
    expect(rolesFromAssertion(c, {})).toEqual(['read_only']);
  });

  it('rejects an unknown role in a mapping and bumps version on update', () => {
    expect(() =>
      createIdpConfig({
        tenantId: 't1',
        protocol: 'oidc',
        issuer: 'x',
        // @ts-expect-error deliberately invalid role
        attributeMappings: [{ attribute: 'g', equals: 'v', role: 'wizard' }],
        now: NOW,
      }),
    ).toThrow(ValidationError);
    const updated = updateIdpConfig(config(), {
      tenantId: 't1',
      protocol: 'oidc',
      issuer: 'https://idp2',
      now: '2026-07-16T00:00:00.000Z',
    });
    expect(updated.version).toBe(2);
    expect(updated.createdAt).toBe(NOW);
    expect(updated.protocol).toBe('oidc');
  });
});

describe('managed user lifecycle (SCIM §8.1)', () => {
  const user = () =>
    provisionUser({
      id: 'u1',
      tenantId: 't1',
      externalId: 'ext-1',
      email: 'Jordan@Acme.com',
      displayName: 'Jordan',
      roles: ['dispatcher'],
      source: 'scim',
      now: NOW,
    });

  it('provisions a normalized, active user', () => {
    const u = user();
    expect(u.email).toBe('jordan@acme.com');
    expect(u.status).toBe('active');
    expect(u.version).toBe(1);
  });

  it('rejects an invalid email or empty role set', () => {
    expect(() => provisionUser({ ...({} as never), id: 'x', tenantId: 't1', externalId: 'e', email: 'bad', displayName: '', roles: ['dispatcher'], source: 'scim', now: NOW })).toThrow(ValidationError);
    expect(() => provisionUser({ id: 'x', tenantId: 't1', externalId: 'e', email: 'a@b.co', displayName: '', roles: [], source: 'scim', now: NOW })).toThrow(ValidationError);
  });

  it('replaces roles and bumps version', () => {
    const u = replaceUser(user(), { roles: ['operations_manager'], now: NOW });
    expect(u.roles).toEqual(['operations_manager']);
    expect(u.version).toBe(2);
  });

  it('deactivates (SCIM active:false) and refuses a double-deactivate', () => {
    const off = setUserActive(user(), false, NOW);
    expect(off.status).toBe('deactivated');
    expect(off.version).toBe(2);
    expect(() => setUserActive(off, false, NOW)).toThrow(ConflictError);
    const on = setUserActive(off, true, NOW);
    expect(on.status).toBe('active');
  });
});

describe('advanced RBAC: custom roles (§8.5)', () => {
  it('composes a bounded custom role and resolves effective permissions', () => {
    const role = createCustomRole({
      id: 'cr1',
      tenantId: 't1',
      name: 'Lane Auditor',
      permissions: ['loads:read', 'audit:report'],
      derivedFrom: ['compliance_analyst'],
      now: NOW,
    });
    expect(role.permissions).toContain('audit:report');
    const perms = resolveEffectivePermissions(['read_only'], [role]);
    expect(perms).toContain('audit:report'); // from the custom role
    expect(perms).toContain('loads:read'); // held by both
  });

  it('blocks privilege escalation beyond the derived-from base roles', () => {
    try {
      createCustomRole({
        id: 'cr2',
        tenantId: 't1',
        name: 'Sneaky',
        permissions: ['keys:manage'], // not held by read_only
        derivedFrom: ['read_only'],
        now: NOW,
      });
      throw new Error('expected createCustomRole to throw');
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect(((e as ValidationError).details as string[]).join(' ')).toMatch(/privilege escalation/);
    }
  });

  it('rejects unknown permissions and unknown base roles', () => {
    expect(() =>
      createCustomRole({ id: 'x', tenantId: 't1', name: 'n', permissions: ['not:real'], derivedFrom: ['read_only'], now: NOW }),
    ).toThrow(ValidationError);
    expect(() =>
      // @ts-expect-error invalid base role
      createCustomRole({ id: 'x', tenantId: 't1', name: 'n', permissions: ['loads:read'], derivedFrom: ['wizard'], now: NOW }),
    ).toThrow(ValidationError);
  });
});
