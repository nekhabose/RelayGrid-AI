import type { Role } from '@relaygrid/contracts';

/**
 * The eight product personas from spec §5, each mapped to the concrete RBAC
 * roles (spec §8.4) whose grants back their surfaces. The dev-login screen mints
 * a persona's roles into a token; in production these are the roles the IdP
 * asserts. `home` is where the persona lands after login.
 */
export interface Persona {
  id: string;
  label: string;
  blurb: string;
  roles: Role[];
  home: string;
}

export const PERSONAS: Persona[] = [
  {
    id: 'broker-rep',
    label: 'Broker Rep',
    blurb: 'Sources capacity, negotiates, and covers loads.',
    roles: ['carrier_sales'],
    home: '/broker',
  },
  {
    id: 'operations-manager',
    label: 'Operations Manager',
    blurb: 'Owns broker config, the approval queue, and SLA posture.',
    roles: ['operations_manager'],
    home: '/broker',
  },
  {
    id: 'account-manager',
    label: 'Account Manager',
    blurb: 'Read-mostly view of loads, tracking, and the carrier portal.',
    roles: ['account_manager'],
    home: '/broker',
  },
  {
    id: 'carrier-dispatcher',
    label: 'Carrier Dispatcher',
    blurb: 'Runs the carrier portal: offers, drivers, and tracking.',
    roles: ['dispatcher'],
    home: '/carrier',
  },
  {
    id: 'driver',
    label: 'Driver',
    blurb: 'Mobile check-ins, documents, and proof of delivery.',
    roles: ['driver'],
    home: '/account',
  },
  {
    id: 'compliance-analyst',
    label: 'Compliance Analyst',
    blurb: 'Decides fraud cases and pulls audit / compliance reports.',
    roles: ['compliance_analyst'],
    home: '/compliance/fraud',
  },
  {
    id: 'platform-admin',
    label: 'Platform Admin',
    blurb: 'Identity, SCIM, EDI, and integration connectors.',
    roles: ['administrator'],
    home: '/admin/identity',
  },
  {
    id: 'org-owner',
    label: 'Org Owner',
    blurb: 'Full enterprise surface incl. customer-managed keys.',
    roles: ['org_owner'],
    home: '/broker',
  },
];

export function personaById(id: string): Persona | undefined {
  return PERSONAS.find((p) => p.id === id);
}
