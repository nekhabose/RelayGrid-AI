import { describe, it, expect } from 'vitest';
import { can, permissionsForRole, permissionsForRoles } from './rbac';

describe('rbac', () => {
  it('grants booking to carrier_sales but not to read_only', () => {
    expect(can(['carrier_sales'], 'loads:book')).toBe(true);
    expect(can(['read_only'], 'loads:book')).toBe(false);
  });

  it('grants rate approval only to approver roles', () => {
    expect(can(['operations_manager'], 'rates:approve')).toBe(true);
    expect(can(['carrier_sales'], 'rates:approve')).toBe(false);
  });

  it('unions permissions across multiple roles', () => {
    expect(can(['read_only', 'operations_manager'], 'rates:approve')).toBe(true);
    const perms = permissionsForRoles(['read_only', 'finance_analyst']);
    expect(perms).toContain('data:export');
    expect(perms).toContain('rates:view');
  });

  it('driver cannot create pings but dispatcher can', () => {
    expect(can(['driver'], 'ping:create')).toBe(false);
    expect(can(['dispatcher'], 'ping:create')).toBe(true);
  });

  it('platform_administrator holds the fraud review permission', () => {
    expect(permissionsForRole('platform_administrator')).toContain('fraud:review');
  });
});
