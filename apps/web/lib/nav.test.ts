import { describe, it, expect } from 'vitest';
import { visibleNav, canAccessRoute, firstAccessibleHref } from './nav';

describe('role-aware navigation (G3.1)', () => {
  it('shows a compliance analyst the fraud + audit surfaces, not admin identity', () => {
    const sections = visibleNav(['compliance_analyst']);
    const labels = sections.flatMap((s) => s.items.map((i) => i.label));
    expect(labels).toContain('Fraud queue');
    expect(labels).toContain('Audit & reporting');
    expect(labels).not.toContain('Identity & SSO');
    expect(labels).not.toContain('Encryption keys');
  });

  it('gives an operations manager the broker approval queue but not fraud review', () => {
    const sections = visibleNav(['operations_manager']);
    const labels = sections.flatMap((s) => s.items.map((i) => i.label));
    expect(labels).toContain('Approval queue');
    expect(labels).toContain('Carriers & capacity');
    expect(labels).not.toContain('Fraud queue');
  });

  it('grants org_owner the encryption keys surface', () => {
    const labels = visibleNav(['org_owner']).flatMap((s) => s.items.map((i) => i.label));
    expect(labels).toContain('Encryption keys');
  });

  it('shows launch readiness to launch:read holders (ops manager) but not a dispatcher (G5)', () => {
    expect(visibleNav(['operations_manager']).flatMap((s) => s.items.map((i) => i.label))).toContain('Launch readiness');
    expect(visibleNav(['dispatcher']).flatMap((s) => s.items.map((i) => i.label))).not.toContain('Launch readiness');
    expect(canAccessRoute(['operations_manager'], '/admin/launch')).toBe(true);
    expect(canAccessRoute(['dispatcher'], '/admin/launch')).toBe(false);
  });

  it('mirrors the API RBAC map for route access', () => {
    expect(canAccessRoute(['dispatcher'], '/broker/loads/abc')).toBe(true); // prefix match, loads:read
    expect(canAccessRoute(['driver'], '/compliance/fraud')).toBe(false); // driver lacks fraud:review
    expect(canAccessRoute(['compliance_analyst'], '/compliance/fraud')).toBe(true);
    expect(canAccessRoute(['dispatcher'], '/admin/keys')).toBe(false); // dispatcher lacks keys:manage
  });

  it('lands each role on a surface it can actually see', () => {
    // compliance_analyst holds loads:read → the broker dashboard is its first surface.
    expect(firstAccessibleHref(['compliance_analyst'])).toBe('/broker');
    expect(firstAccessibleHref(['operations_manager'])).toBe('/broker');
    // driver's thin grant maps to no console section → safe /account fallback (no loop).
    expect(firstAccessibleHref(['driver'])).toBe('/account');
    expect(firstAccessibleHref([])).toBe('/account');
  });
});
