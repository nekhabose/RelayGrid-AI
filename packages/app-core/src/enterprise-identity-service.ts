import {
  ConflictError,
  NotFoundError,
  type MutableRepository,
  type Permission,
  type RequestContext,
  type Role,
} from '@relaygrid/contracts';
import {
  createCustomRole,
  createIdpConfig,
  provisionUser,
  replaceUser,
  resolveEffectivePermissions,
  rolesFromAssertion,
  setUserActive,
  updateIdpConfig,
  type AttributeRoleMapping,
  type CustomRole,
  type IdentityProviderConfig,
  type ManagedUser,
  type ProvisioningSource,
  type SsoProtocol,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface EnterpriseIdentityServiceDeps extends ServiceDeps {
  idpConfigs: MutableRepository<IdentityProviderConfig>;
  managedUsers: MutableRepository<ManagedUser>;
  customRoles: MutableRepository<CustomRole>;
}

export interface ConfigureIdpInput {
  protocol: SsoProtocol;
  issuer: string;
  enforcedDomains?: string[];
  jitProvisioning?: boolean;
  defaultRole?: Role;
  attributeMappings?: AttributeRoleMapping[];
  scimEnabled?: boolean;
}

export interface ScimProvisionInput {
  externalId: string;
  email: string;
  displayName?: string;
  roles: Role[];
}

export interface JitProvisionInput {
  externalId: string;
  email: string;
  displayName?: string;
  attributes: Record<string, string | string[]>;
}

export interface DefineRoleInput {
  name: string;
  description?: string;
  permissions: string[];
  derivedFrom: Role[];
}

/**
 * Enterprise identity service (spec §8 / plan Phase 5). Owns the tenant's SSO/
 * SCIM configuration, SCIM-driven user lifecycle, JIT provisioning from an SSO
 * assertion, and tenant-defined custom RBAC roles. Every mapping is
 * deterministic (the domain decides roles/permissions); the service adds the
 * guarded flow — auth, optimistic-locked persistence, events, and audit. SCIM
 * and JIT run under `scim:provision` (a service-account permission); IdP config
 * and custom roles under `identity:manage`.
 */
export class EnterpriseIdentityService {
  constructor(private readonly deps: EnterpriseIdentityServiceDeps) {}

  private now(): string {
    return this.deps.clock.now().toISOString();
  }

  // --- IdP config (§8.1–8.3) ------------------------------------------------

  async configureIdp(ctx: RequestContext, input: ConfigureIdpInput): Promise<IdentityProviderConfig> {
    return withSpan('EnterpriseIdentityService.configureIdp', async () => {
      authorize(ctx, 'identity:manage', ctx.tenantId);
      const existing = await this.deps.idpConfigs.findById(ctx, ctx.tenantId);
      const now = this.now();
      const payload = { tenantId: ctx.tenantId, ...input, now };
      const config = existing ? updateIdpConfig(existing, payload) : createIdpConfig(payload);
      if (existing) {
        await this.deps.idpConfigs.update(ctx, config, existing.version);
      } else {
        await this.deps.idpConfigs.insert(ctx, config);
      }
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'identity.idp_configured',
          aggregateId: ctx.tenantId,
          aggregateType: 'idp_config',
          payload: { protocol: config.protocol, enforcedDomains: config.enforcedDomains.length },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'identity.configure_idp',
        resourceType: 'idp_config',
        resourceId: ctx.tenantId,
        outcome: 'success',
        metadata: { protocol: config.protocol, scimEnabled: config.scimEnabled },
      });
      return config;
    });
  }

  async getIdp(ctx: RequestContext): Promise<IdentityProviderConfig | null> {
    authorize(ctx, 'identity:manage', ctx.tenantId);
    return this.deps.idpConfigs.findById(ctx, ctx.tenantId);
  }

  // --- SCIM user lifecycle (§8.1) ------------------------------------------

  private async findByExternalId(ctx: RequestContext, externalId: string): Promise<ManagedUser | null> {
    const all = await this.deps.managedUsers.list(ctx);
    return all.find((u) => u.externalId === externalId) ?? null;
  }

  /** SCIM create-or-replace: idempotent per (tenant, externalId). */
  async scimProvision(ctx: RequestContext, input: ScimProvisionInput): Promise<ManagedUser> {
    return withSpan('EnterpriseIdentityService.scimProvision', async () => {
      authorize(ctx, 'scim:provision', ctx.tenantId);
      return this.provision(ctx, { ...input, source: 'scim' });
    });
  }

  /** JIT provisioning from a validated SSO assertion (§8.2). */
  async jitProvision(ctx: RequestContext, input: JitProvisionInput): Promise<ManagedUser> {
    return withSpan('EnterpriseIdentityService.jitProvision', async () => {
      authorize(ctx, 'scim:provision', ctx.tenantId);
      const config = await this.deps.idpConfigs.findById(ctx, ctx.tenantId);
      if (!config) throw new NotFoundError('no IdP configured for tenant');
      if (!config.jitProvisioning) throw new ConflictError('JIT provisioning is disabled for this tenant');
      const roles = rolesFromAssertion(config, input.attributes);
      return this.provision(ctx, {
        externalId: input.externalId,
        email: input.email,
        displayName: input.displayName,
        roles,
        source: 'jit_sso',
      });
    });
  }

  private async provision(
    ctx: RequestContext,
    input: ScimProvisionInput & { source: ProvisioningSource },
  ): Promise<ManagedUser> {
    const existing = await this.findByExternalId(ctx, input.externalId);
    const now = this.now();
    let saved: ManagedUser;
    if (existing) {
      const next = replaceUser(existing, {
        email: input.email,
        displayName: input.displayName,
        roles: input.roles,
        now,
      });
      saved = await this.deps.managedUsers.update(ctx, next, existing.version);
    } else {
      const created = provisionUser({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        externalId: input.externalId,
        email: input.email,
        displayName: input.displayName ?? '',
        roles: input.roles,
        source: input.source,
        now,
      });
      saved = await this.deps.managedUsers.insert(ctx, created);
    }
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'identity.user_provisioned',
        aggregateId: saved.id,
        aggregateType: 'managed_user',
        payload: { externalId: saved.externalId, source: saved.source, roles: saved.roles },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'identity.provision_user',
      resourceType: 'managed_user',
      resourceId: saved.id,
      outcome: 'success',
      metadata: { source: saved.source, roles: saved.roles, replaced: Boolean(existing) },
    });
    return saved;
  }

  /** SCIM deprovisioning (`active:false`) — immediate access removal (§8.1). */
  async scimDeactivate(ctx: RequestContext, externalId: string): Promise<ManagedUser> {
    return withSpan('EnterpriseIdentityService.scimDeactivate', async () => {
      authorize(ctx, 'scim:provision', ctx.tenantId);
      const user = await this.findByExternalId(ctx, externalId);
      if (!user) throw new NotFoundError(`user ${externalId} not found`);
      // setUserActive throws ConflictError on an already-deactivated user.
      const next = setUserActive(user, false, this.now());
      const saved = await this.deps.managedUsers.update(ctx, next, user.version);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'identity.user_deactivated',
          aggregateId: saved.id,
          aggregateType: 'managed_user',
          payload: { externalId: saved.externalId },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'identity.deactivate_user',
        resourceType: 'managed_user',
        resourceId: saved.id,
        outcome: 'success',
      });
      return saved;
    });
  }

  async listUsers(ctx: RequestContext): Promise<ManagedUser[]> {
    authorize(ctx, 'scim:provision', ctx.tenantId);
    return this.deps.managedUsers.list(ctx);
  }

  // --- Advanced RBAC: custom roles (§8.5) ----------------------------------

  async defineRole(ctx: RequestContext, input: DefineRoleInput): Promise<CustomRole> {
    return withSpan('EnterpriseIdentityService.defineRole', async () => {
      authorize(ctx, 'identity:manage', ctx.tenantId);
      // createCustomRole enforces the privilege-escalation guard.
      const role = createCustomRole({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        name: input.name,
        description: input.description,
        permissions: input.permissions,
        derivedFrom: input.derivedFrom,
        now: this.now(),
      });
      await this.deps.customRoles.insert(ctx, role);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'identity.role_defined',
          aggregateId: role.id,
          aggregateType: 'custom_role',
          payload: { name: role.name, permissions: role.permissions.length },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'identity.define_role',
        resourceType: 'custom_role',
        resourceId: role.id,
        outcome: 'success',
        metadata: { name: role.name, derivedFrom: role.derivedFrom },
      });
      return role;
    });
  }

  async listRoles(ctx: RequestContext): Promise<CustomRole[]> {
    authorize(ctx, 'identity:manage', ctx.tenantId);
    return this.deps.customRoles.list(ctx);
  }

  /** Effective permission set for built-in roles + this tenant's custom roles. */
  async effectivePermissions(ctx: RequestContext, builtInRoles: Role[]): Promise<Permission[]> {
    authorize(ctx, 'identity:manage', ctx.tenantId);
    const custom = await this.deps.customRoles.list(ctx);
    return resolveEffectivePermissions(builtInRoles, custom);
  }
}
