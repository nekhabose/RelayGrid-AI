import { type Permission, type Role } from '@relaygrid/contracts';

/**
 * Role → permission grants (spec §8.4, §8.5). Deterministic and pure: the LLM
 * never decides authorization. `platform_administrator` and `org_owner` are
 * super-roles within their scope.
 */
const GRANTS: Record<Role, Permission[]> = {
  org_owner: [
    'rates:view',
    'rates:edit',
    'rates:approve',
    'loads:book',
    'carriers:edit',
    'documents:view',
    'integrations:manage',
    'recordings:view',
    'data:export',
    'agent_settings:manage',
    'users:manage',
    'fraud:review',
    'overrides:perform',
    'ping:create',
    'ping:read',
  ],
  administrator: [
    'rates:view',
    'rates:edit',
    'loads:book',
    'carriers:edit',
    'documents:view',
    'integrations:manage',
    'recordings:view',
    'agent_settings:manage',
    'users:manage',
    'ping:create',
    'ping:read',
  ],
  operations_manager: [
    'rates:view',
    'rates:approve',
    'loads:book',
    'carriers:edit',
    'documents:view',
    'recordings:view',
    'overrides:perform',
    'ping:create',
    'ping:read',
  ],
  carrier_sales: [
    'rates:view',
    'rates:edit',
    'loads:book',
    'carriers:edit',
    'documents:view',
    'ping:create',
    'ping:read',
  ],
  account_manager: ['rates:view', 'documents:view', 'ping:read'],
  dispatcher: ['rates:view', 'carriers:edit', 'documents:view', 'ping:create', 'ping:read'],
  driver: ['documents:view'],
  compliance_analyst: ['fraud:review', 'documents:view', 'recordings:view', 'ping:read'],
  finance_analyst: ['rates:view', 'data:export', 'ping:read'],
  read_only: ['rates:view', 'documents:view', 'ping:read'],
  integration_service: ['ping:create', 'ping:read'],
  platform_support: ['ping:read'],
  platform_administrator: [
    'rates:view',
    'rates:edit',
    'rates:approve',
    'loads:book',
    'carriers:edit',
    'documents:view',
    'integrations:manage',
    'recordings:view',
    'data:export',
    'agent_settings:manage',
    'users:manage',
    'fraud:review',
    'overrides:perform',
    'ping:create',
    'ping:read',
  ],
};

export function permissionsForRole(role: Role): readonly Permission[] {
  return GRANTS[role];
}

/** True iff any of the actor's roles grants `permission`. */
export function can(roles: readonly Role[], permission: Permission): boolean {
  return roles.some((role) => GRANTS[role]?.includes(permission));
}

/** All permissions held across the actor's roles. */
export function permissionsForRoles(roles: readonly Role[]): Permission[] {
  const set = new Set<Permission>();
  for (const role of roles) {
    for (const perm of GRANTS[role] ?? []) set.add(perm);
  }
  return [...set];
}
