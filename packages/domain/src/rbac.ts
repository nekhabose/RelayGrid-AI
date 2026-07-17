import { type Permission, type Role } from '@relaygrid/contracts';

/**
 * Role → permission grants (spec §8.4, §8.5). Deterministic and pure: the LLM
 * never decides authorization. `platform_administrator` and `org_owner` are
 * super-roles within their scope.
 */
/** Operational freight permissions granted to hands-on broker roles (§8.5). */
const FREIGHT_OPS: Permission[] = [
  'loads:create',
  'loads:read',
  'carriers:read',
  'availability:manage',
  'matching:run',
  'negotiation:manage',
  'loads:book',
  'bookings:read',
  // Phase 2 — hands-on broker roles track shipments and handle documents.
  'tracking:read',
  'tracking:manage',
  'documents:manage',
  // Phase 3 — carrier dispatcher side: manage drivers, appointments, and read
  // the carrier portal surface.
  'drivers:manage',
  'appointments:manage',
  'carrier_portal:read',
  // Use case 1 — place/settle autonomous carrier availability calls.
  'voice:manage',
  // Phase 4 — two-sided marketplace: read the match graph / rate recs / liquidity
  // and drive carrier-falloff re-cover.
  'marketplace:read',
  'recovery:manage',
];

const GRANTS: Record<Role, Permission[]> = {
  org_owner: [
    'rates:view',
    'rates:edit',
    'rates:approve',
    'carriers:edit',
    'documents:view',
    'integrations:manage',
    'integrations:sync',
    'email:manage',
    'messaging:manage',
    'recordings:view',
    'data:export',
    'agent_settings:manage',
    'users:manage',
    'fraud:review',
    'overrides:perform',
    'broker_config:manage',
    'reviews:decide',
    // Phase 5 — enterprise platform (org owner holds the full enterprise surface).
    'identity:manage',
    'scim:provision',
    'audit:report',
    'keys:manage',
    'sla:read',
    'edi:process',
    'compliance:erase',
    // Phase G5 — launch readiness: the org owner owns go/no-go, rollout, and pilot backfill.
    'launch:read',
    'deploy:manage',
    'tenants:provision',
    ...FREIGHT_OPS,
    'ping:create',
    'ping:read',
  ],
  administrator: [
    'rates:view',
    'rates:edit',
    'carriers:edit',
    'documents:view',
    'integrations:manage',
    'integrations:sync',
    'email:manage',
    'messaging:manage',
    'recordings:view',
    'agent_settings:manage',
    'users:manage',
    'broker_config:manage',
    'reviews:decide',
    // Phase 5 — enterprise platform (admins run identity, connectors, and audit).
    'identity:manage',
    'scim:provision',
    'audit:report',
    'sla:read',
    'edi:process',
    'compliance:erase',
    // Phase G5 — launch readiness: admins run the cutover (rollout + backfill + go/no-go).
    'launch:read',
    'deploy:manage',
    'tenants:provision',
    ...FREIGHT_OPS,
    'ping:create',
    'ping:read',
  ],
  operations_manager: [
    'rates:view',
    'rates:approve',
    'carriers:edit',
    'documents:view',
    'recordings:view',
    'overrides:perform',
    'broker_config:manage',
    'reviews:decide',
    'integrations:sync',
    'email:manage',
    'messaging:manage',
    // Phase 5 — ops managers read enterprise SLA / DR posture.
    'sla:read',
    // Phase G5 — ops managers read the launch-readiness posture (no cutover control).
    'launch:read',
    ...FREIGHT_OPS,
    'ping:create',
    'ping:read',
  ],
  carrier_sales: [
    'rates:view',
    'rates:edit',
    'carriers:edit',
    'documents:view',
    'email:manage',
    'messaging:manage',
    ...FREIGHT_OPS,
    'ping:create',
    'ping:read',
  ],
  account_manager: [
    'rates:view',
    'documents:view',
    'loads:read',
    'carriers:read',
    'bookings:read',
    'tracking:read',
    'email:manage',
    'messaging:manage',
    'carrier_portal:read',
    'marketplace:read',
    'ping:read',
  ],
  dispatcher: [
    'rates:view',
    'carriers:edit',
    'documents:view',
    ...FREIGHT_OPS,
    'ping:create',
    'ping:read',
  ],
  driver: ['documents:view', 'documents:manage', 'tracking:manage'],
  compliance_analyst: [
    'fraud:review',
    'documents:view',
    'recordings:view',
    'loads:read',
    'carriers:read',
    // Phase 5 — compliance analysts own audit / compliance reporting.
    'audit:report',
    // Phase G4 — data-retention / right-to-erasure is a compliance function.
    'compliance:erase',
    'ping:read',
  ],
  finance_analyst: ['rates:view', 'data:export', 'loads:read', 'bookings:read', 'ping:read'],
  read_only: ['rates:view', 'documents:view', 'loads:read', 'carriers:read', 'bookings:read', 'carrier_portal:read', 'marketplace:read', 'ping:read'],
  integration_service: [
    'loads:create',
    'loads:read',
    'carriers:read',
    'availability:manage',
    'integrations:sync',
    'tracking:manage',
    'documents:manage',
    // Phase 5 — the integration service account provisions users (SCIM) and
    // ingests EDI interchanges from external systems.
    'scim:provision',
    'edi:process',
    'ping:create',
    'ping:read',
  ],
  platform_support: ['loads:read', 'tracking:read', 'sla:read', 'launch:read', 'ping:read'],
  platform_administrator: [
    'rates:view',
    'rates:edit',
    'rates:approve',
    'carriers:edit',
    'documents:view',
    'integrations:manage',
    'integrations:sync',
    'email:manage',
    'messaging:manage',
    'recordings:view',
    'data:export',
    'agent_settings:manage',
    'users:manage',
    'fraud:review',
    'overrides:perform',
    'broker_config:manage',
    'reviews:decide',
    // Phase 5 — platform administrators hold the full enterprise surface.
    'identity:manage',
    'scim:provision',
    'audit:report',
    'keys:manage',
    'sla:read',
    'edi:process',
    'compliance:erase',
    // Phase G5 — platform administrators hold the full launch-readiness surface.
    'launch:read',
    'deploy:manage',
    'tenants:provision',
    ...FREIGHT_OPS,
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
