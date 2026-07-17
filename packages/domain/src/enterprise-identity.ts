import type { TenantOwned } from '@relaygrid/contracts';
import { ConflictError, ValidationError, isPermission, isRole } from '@relaygrid/contracts';
import type { Permission, Role } from '@relaygrid/contracts';
import { StateMachine } from './state-machine';
import { permissionsForRoles } from './rbac';
import { ASSERTION_ALGS, isAssertionAlg, type AssertionAlg } from './sso-assertion';

/**
 * Enterprise identity (spec §8 / plan Phase 5). Everything here is DETERMINISTIC:
 * an identity provider's assertion or a SCIM request is mapped to a managed user
 * and a role set by explicit, tenant-configured rules — no model decides who a
 * user is or what they may do (§26.7). Three capabilities:
 *
 *   1. SSO/SAML/OIDC hardening + JIT provisioning (§8.1–8.3): an IdP config with
 *      enforced-SSO domains and an attribute→role mapping, so a first login is
 *      provisioned just-in-time with exactly the roles the assertion authorizes.
 *   2. SCIM 2.0 provisioning (§8.1): create / replace / deactivate managed users
 *      driven by an external directory, group memberships mapping to roles.
 *   3. Advanced RBAC (§8.4/§8.5): tenant-defined custom roles composed of base
 *      permissions, resolved into an effective permission set alongside the
 *      built-in roles — never granting a permission the tenant isn't allowed to.
 */

// --- §8.1–8.3 Identity provider config + JIT provisioning ------------------

export const SSO_PROTOCOLS = ['saml', 'oidc'] as const;
export type SsoProtocol = (typeof SSO_PROTOCOLS)[number];

/** One rule mapping an IdP assertion attribute value to an internal role. */
export interface AttributeRoleMapping {
  /** The assertion attribute inspected (e.g. `groups`, `department`). */
  attribute: string;
  /** The attribute value that triggers the grant (case-insensitive). */
  equals: string;
  role: Role;
}

/**
 * A tenant's SSO/SCIM configuration (a per-tenant singleton keyed by tenantId).
 * `enforcedDomains` are email domains that MUST authenticate through this IdP —
 * a password login for such a domain is rejected upstream (§8.3 hardening).
 */
export interface IdentityProviderConfig extends TenantOwned {
  id: string;
  tenantId: string;
  protocol: SsoProtocol;
  issuer: string;
  /** Email domains forced through SSO (lower-cased, no `@`). */
  enforcedDomains: string[];
  /** JIT-provision a user on first successful assertion (§8.2). */
  jitProvisioning: boolean;
  /** Role assigned when no attribute mapping matches (least privilege). */
  defaultRole: Role;
  attributeMappings: AttributeRoleMapping[];
  scimEnabled: boolean;
  /**
   * Signature algorithm of the IdP's SSO assertions (§8.3). `RS*` uses the
   * IdP's signing certificate/public key; `HS256` a shared secret.
   */
  signingAlg: AssertionAlg;
  /**
   * Trust material verifying assertion signatures — PEM public key(s) /
   * certificate(s) for `RS*`, or the shared secret for `HS256`. Multiple entries
   * support key rotation. Empty ⇒ JIT provisioning cannot verify and fails
   * closed (a signed assertion is required — §3.2 hardening).
   */
  signingKeys: string[];
  /** Expected assertion audience (`aud`), if the IdP scopes tokens to us. */
  audience?: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface NewIdpConfigInput {
  tenantId: string;
  protocol: SsoProtocol;
  issuer: string;
  enforcedDomains?: string[];
  jitProvisioning?: boolean;
  defaultRole?: Role;
  attributeMappings?: AttributeRoleMapping[];
  scimEnabled?: boolean;
  signingAlg?: AssertionAlg;
  signingKeys?: string[];
  audience?: string;
  now: string;
}

function normDomain(d: string): string {
  return d.trim().toLowerCase().replace(/^@/, '');
}

export function createIdpConfig(input: NewIdpConfigInput): IdentityProviderConfig {
  const errors: string[] = [];
  if (!input.issuer.trim()) errors.push('issuer is required');
  const defaultRole = input.defaultRole ?? 'read_only';
  if (!isRole(defaultRole)) errors.push(`unknown defaultRole ${defaultRole}`);
  for (const m of input.attributeMappings ?? []) {
    if (!isRole(m.role)) errors.push(`unknown role in mapping: ${m.role}`);
    if (!m.attribute.trim() || !m.equals.trim()) errors.push('mapping needs attribute and equals');
  }
  const signingAlg = input.signingAlg ?? 'RS256';
  if (!isAssertionAlg(signingAlg)) errors.push(`unknown signingAlg ${signingAlg} (one of ${ASSERTION_ALGS.join(', ')})`);
  const signingKeys = (input.signingKeys ?? []).map((k) => k.trim()).filter(Boolean);
  if (errors.length) throw new ValidationError('IdP config failed validation', errors);
  return {
    id: input.tenantId,
    tenantId: input.tenantId,
    protocol: input.protocol,
    issuer: input.issuer.trim(),
    enforcedDomains: [...new Set((input.enforcedDomains ?? []).map(normDomain).filter(Boolean))],
    jitProvisioning: input.jitProvisioning ?? true,
    defaultRole,
    attributeMappings: input.attributeMappings ?? [],
    scimEnabled: input.scimEnabled ?? false,
    signingAlg,
    signingKeys,
    audience: input.audience?.trim() || undefined,
    createdAt: input.now,
    updatedAt: input.now,
    version: 1,
  };
}

export function updateIdpConfig(
  existing: IdentityProviderConfig,
  input: NewIdpConfigInput,
): IdentityProviderConfig {
  const next = createIdpConfig(input);
  return { ...next, createdAt: existing.createdAt, updatedAt: input.now, version: existing.version + 1 };
}

/** True iff `email`'s domain is forced through this tenant's IdP (§8.3). */
export function isSsoEnforced(config: IdentityProviderConfig, email: string): boolean {
  const at = email.lastIndexOf('@');
  if (at < 0) return false;
  return config.enforcedDomains.includes(email.slice(at + 1).toLowerCase());
}

/**
 * Map a validated SSO assertion to the roles the tenant's config authorizes.
 * Multi-valued attributes (arrays) match if ANY value equals the rule; a scalar
 * matches by equality. Falls back to the least-privilege default role so a user
 * is never provisioned with nothing (which would strand them) or with more than
 * the assertion earns.
 */
export function rolesFromAssertion(
  config: IdentityProviderConfig,
  attributes: Record<string, string | string[]>,
): Role[] {
  const roles = new Set<Role>();
  for (const m of config.attributeMappings) {
    const raw = attributes[m.attribute];
    if (raw === undefined) continue;
    const values = (Array.isArray(raw) ? raw : [raw]).map((v) => v.toLowerCase());
    if (values.includes(m.equals.toLowerCase())) roles.add(m.role);
  }
  if (roles.size === 0) roles.add(config.defaultRole);
  return [...roles];
}

// --- Managed user (SCIM + JIT) ---------------------------------------------

export const USER_STATUSES = ['active', 'deactivated'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/** How a managed user entered the tenant — for the §8.6 audit trail. */
export type ProvisioningSource = 'scim' | 'jit_sso' | 'manual';

export interface ManagedUser extends TenantOwned {
  id: string;
  tenantId: string;
  /** Stable external directory id (SCIM `externalId` / IdP subject). */
  externalId: string;
  email: string;
  displayName: string;
  roles: Role[];
  status: UserStatus;
  source: ProvisioningSource;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export const userStateMachine = new StateMachine<UserStatus>({
  active: ['deactivated'],
  deactivated: ['active'],
});

export interface ProvisionUserInput {
  id: string;
  tenantId: string;
  externalId: string;
  email: string;
  displayName: string;
  roles: Role[];
  source: ProvisioningSource;
  now: string;
}

function validateUser(input: { email: string; externalId: string; roles: Role[] }): string[] {
  const errors: string[] = [];
  if (!input.externalId.trim()) errors.push('externalId is required');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email)) errors.push('a valid email is required');
  if (input.roles.length === 0) errors.push('at least one role is required');
  for (const r of input.roles) if (!isRole(r)) errors.push(`unknown role ${r}`);
  return errors;
}

export function provisionUser(input: ProvisionUserInput): ManagedUser {
  const errors = validateUser(input);
  if (errors.length) throw new ValidationError('User provisioning failed validation', errors);
  return {
    id: input.id,
    tenantId: input.tenantId,
    externalId: input.externalId.trim(),
    email: input.email.trim().toLowerCase(),
    displayName: input.displayName.trim() || input.email.trim(),
    roles: [...new Set(input.roles)],
    status: 'active',
    source: input.source,
    createdAt: input.now,
    updatedAt: input.now,
    version: 1,
  };
}

/** SCIM `PUT` replace / attribute update (roles, name, email). Bumps version. */
export function replaceUser(
  existing: ManagedUser,
  patch: { email?: string; displayName?: string; roles?: Role[]; now: string },
): ManagedUser {
  const email = patch.email?.trim().toLowerCase() ?? existing.email;
  const roles = patch.roles ? [...new Set(patch.roles)] : existing.roles;
  const errors = validateUser({ email, externalId: existing.externalId, roles });
  if (errors.length) throw new ValidationError('User update failed validation', errors);
  return {
    ...existing,
    email,
    displayName: patch.displayName?.trim() || existing.displayName,
    roles,
    updatedAt: patch.now,
    version: existing.version + 1,
  };
}

/**
 * SCIM deprovisioning (`active:false`) — an idempotent, safety-critical
 * operation (§8.1): a departed employee loses access immediately. Deactivating
 * an already-deactivated user is a no-op semantically but a conflict for the
 * optimistic-lock update, so a double-delete never silently reactivates.
 */
export function setUserActive(existing: ManagedUser, active: boolean, now: string): ManagedUser {
  const to: UserStatus = active ? 'active' : 'deactivated';
  if (existing.status === to) {
    throw new ConflictError(`user ${existing.id} is already ${to}`);
  }
  userStateMachine.assertTransition(existing.status, to);
  return { ...existing, status: to, updatedAt: now, version: existing.version + 1 };
}

// --- §8.4/§8.5 Advanced RBAC: tenant-defined custom roles ------------------

/**
 * A custom role is a tenant-named bundle of BASE permissions (§8.5). It can only
 * grant permissions that already exist in the platform catalog, and — the
 * privilege-escalation guard — only permissions the composing built-in roles
 * ("derivedFrom") already hold, so a custom role can never widen access beyond
 * what its authors could themselves grant.
 */
export interface CustomRole extends TenantOwned {
  id: string;
  tenantId: string;
  name: string;
  description: string;
  permissions: Permission[];
  /** Built-in roles whose union bounds what this custom role may include. */
  derivedFrom: Role[];
  createdAt: string;
  version: number;
}

export interface NewCustomRoleInput {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  permissions: string[];
  derivedFrom: Role[];
  now: string;
}

export function createCustomRole(input: NewCustomRoleInput): CustomRole {
  const errors: string[] = [];
  if (!input.name.trim()) errors.push('name is required');
  if (input.derivedFrom.length === 0) errors.push('derivedFrom must name at least one base role');
  for (const r of input.derivedFrom) if (!isRole(r)) errors.push(`unknown base role ${r}`);
  const unknown = input.permissions.filter((p) => !isPermission(p));
  if (unknown.length) errors.push(`unknown permissions: ${unknown.join(', ')}`);

  // Privilege-escalation guard: the composed permission set may not exceed the
  // union of what the derived-from base roles already hold.
  const allowed = new Set<Permission>(
    input.derivedFrom.every(isRole) ? permissionsForRoles(input.derivedFrom) : [],
  );
  const escalated = (input.permissions.filter(isPermission) as Permission[]).filter(
    (p) => !allowed.has(p),
  );
  if (escalated.length) {
    errors.push(`privilege escalation: ${escalated.join(', ')} not held by derivedFrom roles`);
  }
  if (errors.length) throw new ValidationError('Custom role failed validation', errors);

  return {
    id: input.id,
    tenantId: input.tenantId,
    name: input.name.trim(),
    description: input.description?.trim() ?? '',
    permissions: [...new Set(input.permissions.filter(isPermission) as Permission[])],
    derivedFrom: [...new Set(input.derivedFrom)],
    createdAt: input.now,
    version: 1,
  };
}

/**
 * Resolve the effective permission set for a principal holding both built-in
 * roles and tenant custom roles (§8.5). The union is deterministic — the same
 * function the authorization layer would consult once tokens carry custom-role
 * claims.
 */
export function resolveEffectivePermissions(
  builtInRoles: readonly Role[],
  customRoles: readonly CustomRole[],
): Permission[] {
  const set = new Set<Permission>(permissionsForRoles([...builtInRoles]));
  for (const cr of customRoles) for (const p of cr.permissions) set.add(p);
  return [...set];
}
