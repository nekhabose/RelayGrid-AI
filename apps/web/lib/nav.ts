import type { Permission, Role } from '@relaygrid/contracts';
import { can } from '@relaygrid/domain';

/**
 * Role-aware navigation model (Workstream G3.1). Each item declares the
 * permission that backs the surface it links to; the sidebar renders an item
 * only when the signed-in roles grant that permission — using the SAME
 * `can(roles, permission)` grant map the API's RbacGuard enforces, so the UI can
 * never offer an action the API would reject. Defence in depth, single source of
 * truth.
 */

export interface NavItem {
  label: string;
  href: string;
  /** Permission required to see (and use) this surface. */
  permission: Permission;
  /** Match child routes too (e.g. /broker/loads/:id). */
  prefix?: boolean;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

export const NAV: NavSection[] = [
  {
    title: 'Broker',
    items: [
      { label: 'Dashboard', href: '/broker', permission: 'loads:read' },
      { label: 'Load board', href: '/broker/loads', permission: 'loads:read', prefix: true },
      { label: 'Carriers & capacity', href: '/broker/capacity', permission: 'availability:manage' },
      { label: 'Approval queue', href: '/broker/reviews', permission: 'reviews:decide' },
    ],
  },
  {
    title: 'Carrier',
    items: [
      { label: 'Carrier dashboard', href: '/carrier', permission: 'carrier_portal:read' },
      { label: 'Offers & negotiation', href: '/carrier/offers', permission: 'negotiation:manage', prefix: true },
      { label: 'Drivers', href: '/carrier/drivers', permission: 'drivers:manage', prefix: true },
      { label: 'Tracking', href: '/carrier/tracking', permission: 'tracking:read', prefix: true },
    ],
  },
  {
    title: 'Ops',
    items: [
      { label: 'Shipments & exceptions', href: '/ops/shipments', permission: 'tracking:read', prefix: true },
      { label: 'Email inbox', href: '/ops/email', permission: 'email:manage', prefix: true },
    ],
  },
  {
    title: 'Compliance',
    items: [
      { label: 'Fraud queue', href: '/compliance/fraud', permission: 'fraud:review', prefix: true },
      { label: 'Audit & reporting', href: '/compliance/audit', permission: 'audit:report' },
    ],
  },
  {
    title: 'Admin',
    items: [
      { label: 'Identity & SSO', href: '/admin/identity', permission: 'identity:manage' },
      { label: 'Integrations', href: '/admin/integrations', permission: 'integrations:manage', prefix: true },
      { label: 'EDI', href: '/admin/edi', permission: 'edi:process' },
      { label: 'Encryption keys', href: '/admin/keys', permission: 'keys:manage' },
      { label: 'SLA & DR', href: '/admin/sla', permission: 'sla:read' },
      { label: 'Observability & SLO', href: '/admin/observability', permission: 'sla:read' },
      { label: 'Launch readiness', href: '/admin/launch', permission: 'launch:read' },
      { label: 'Data retention', href: '/admin/retention', permission: 'compliance:erase' },
    ],
  },
];

/** The nav sections/items visible to a given set of roles. */
export function visibleNav(roles: readonly Role[]): NavSection[] {
  return NAV.map((section) => ({
    title: section.title,
    items: section.items.filter((item) => can(roles, item.permission)),
  })).filter((section) => section.items.length > 0);
}

/** True iff the roles may see this exact route (used by middleware + guards). */
export function canAccessRoute(roles: readonly Role[], pathname: string): boolean {
  for (const section of NAV) {
    for (const item of section.items) {
      const match = item.prefix ? pathname === item.href || pathname.startsWith(item.href + '/') : pathname === item.href;
      if (match) return can(roles, item.permission);
    }
  }
  // Routes not in the nav map (login, home, api) are handled elsewhere.
  return true;
}

/** First landing route the roles can actually see. Falls back to /account (an
 *  always-accessible profile page) so a role with no console surface — e.g. the
 *  thin `driver` grant — still lands somewhere and never loops through /login. */
export function firstAccessibleHref(roles: readonly Role[]): string {
  const sections = visibleNav(roles);
  return sections[0]?.items[0]?.href ?? '/account';
}
