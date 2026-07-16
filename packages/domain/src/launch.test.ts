import { describe, it, expect } from 'vitest';
import { assessLaunchReadiness, type LaunchCriterion } from './launch';

function crit(key: string, status: LaunchCriterion['status']): LaunchCriterion {
  return { key, description: key, category: 'durability', status, detail: `${key} ${status}` };
}

describe('launch readiness go/no-go (§G5)', () => {
  it('is no_go with an empty checklist (nothing proven)', () => {
    const r = assessLaunchReadiness([]);
    expect(r.decision).toBe('no_go');
    expect(r.total).toBe(0);
  });

  it('is go when every criterion passes', () => {
    const r = assessLaunchReadiness([crit('durability', 'pass'), crit('auth', 'pass'), crit('dr', 'pass')]);
    expect(r.decision).toBe('go');
    expect(r.passed).toBe(3);
    expect(r.blockers).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('is conditional_go when a criterion only warns', () => {
    const r = assessLaunchReadiness([crit('durability', 'pass'), crit('dr', 'warn')]);
    expect(r.decision).toBe('conditional_go');
    expect(r.warnings).toEqual(['dr']);
    expect(r.blockers).toEqual([]);
  });

  it('is no_go — and lists blockers — when any criterion fails, even alongside warnings', () => {
    const r = assessLaunchReadiness([crit('auth', 'pass'), crit('dr', 'warn'), crit('security', 'fail')]);
    expect(r.decision).toBe('no_go');
    expect(r.blockers).toEqual(['security']);
    expect(r.warnings).toEqual(['dr']);
  });
});
