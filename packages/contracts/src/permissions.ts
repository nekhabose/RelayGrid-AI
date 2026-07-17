/**
 * RBAC roles (spec §8.4) and fine-grained permissions (spec §8.5).
 * Demo permissions for the Phase 0 reference flow are included alongside the
 * real freight permissions so the hello-world path is exercisable end to end.
 */

export const ROLES = [
  'org_owner',
  'administrator',
  'operations_manager',
  'carrier_sales',
  'account_manager',
  'dispatcher',
  'driver',
  'compliance_analyst',
  'finance_analyst',
  'read_only',
  'integration_service',
  'platform_support',
  'platform_administrator',
] as const;

export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  // Freight permissions (spec §8.5)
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
  // Phase 1 freight permissions
  'loads:create',
  'loads:read',
  'carriers:read',
  'availability:manage',
  'matching:run',
  'negotiation:manage',
  'bookings:read',
  'broker_config:manage',
  'reviews:decide',
  // Phase 2 permissions (TMS & tracking, documents, email)
  'integrations:sync',
  'tracking:read',
  'tracking:manage',
  'documents:manage',
  'email:manage',
  // Phase 3 permissions (carrier dispatcher side)
  'drivers:manage',
  'messaging:manage',
  'appointments:manage',
  'carrier_portal:read',
  'voice:manage', // place/settle autonomous carrier voice calls (use case 1, §15)
  // Phase 4 permissions (two-sided marketplace)
  'marketplace:read',
  'recovery:manage',
  // Phase 5 permissions (enterprise platform)
  'scim:provision', // SCIM 2.0 user lifecycle (service-account style)
  'identity:manage', // IdP config, JIT rules, custom RBAC roles (§8)
  'audit:report', // advanced audit / compliance reporting (§8.6)
  'keys:manage', // customer-managed encryption keys (§32.1)
  'sla:read', // enterprise SLA + DR readiness reporting (§33.1, §33.4)
  'edi:process', // EDI interchange ingestion (§25)
  'compliance:erase', // data-retention / right-to-erasure (Phase G4, §32)
  // Phase G5 permissions (launch readiness)
  'launch:read', // launch-readiness go/no-go posture (Phase G5)
  'deploy:manage', // progressive-delivery rollout + rollback control (Phase G5)
  'tenants:provision', // pilot-tenant provisioning / historical backfill (Phase G5)
  // Phase 0 reference-flow permissions
  'ping:create',
  'ping:read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}
