import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import {
  advanceRollout,
  currentTrafficSplit,
  defaultStages,
  evaluateStep,
  startRollout,
  type RolloutState,
} from './release';

const NOW = '2026-07-15T00:00:00.000Z';

function canary(): RolloutState {
  return startRollout({
    id: 'r1',
    tenantId: 't1',
    strategy: 'canary',
    fromVersion: 'v1.4.0',
    toVersion: 'v1.5.0',
    now: NOW,
  });
}

const healthy = { requestCount: 100, errorRate: 0.005, p95LatencyMs: 180 };

describe('progressive delivery — rollout start (§G5)', () => {
  it('defaults canary to 10/50/100 and blue-green to validate/cutover', () => {
    expect(defaultStages('canary').map((s) => s.trafficPercent)).toEqual([10, 50, 100]);
    expect(defaultStages('blue_green').map((s) => s.trafficPercent)).toEqual([0, 100]);
  });

  it('rejects an equal from/to version and a non-100 final stage', () => {
    expect(() => startRollout({ id: 'r', tenantId: 't', strategy: 'canary', fromVersion: 'v1', toVersion: 'v1', now: NOW })).toThrow(
      ValidationError,
    );
    expect(() =>
      startRollout({
        id: 'r',
        tenantId: 't',
        strategy: 'canary',
        fromVersion: 'v1',
        toVersion: 'v2',
        stages: [{ name: 'partial', trafficPercent: 50 }],
        now: NOW,
      }),
    ).toThrow(ValidationError);
  });

  it('starts in_progress at stage 0 with a 10/90 split', () => {
    const r = canary();
    expect(r.status).toBe('in_progress');
    expect(r.currentStageIndex).toBe(0);
    expect(currentTrafficSplit(r)).toEqual({ toVersion: 10, fromVersion: 90 });
  });
});

describe('progressive delivery — gate evaluation', () => {
  it('holds when traffic is below the minimum (no promote on noise)', () => {
    expect(evaluateStep(canary().gate, { requestCount: 5, errorRate: 0, p95LatencyMs: 50 }).decision).toBe('hold');
  });

  it('rolls back on a breached error rate or latency ceiling', () => {
    expect(evaluateStep(canary().gate, { requestCount: 100, errorRate: 0.2, p95LatencyMs: 100 }).decision).toBe('rollback');
    expect(evaluateStep(canary().gate, { requestCount: 100, errorRate: 0, p95LatencyMs: 9000 }).decision).toBe('rollback');
  });

  it('promotes a healthy sample', () => {
    expect(evaluateStep(canary().gate, healthy).decision).toBe('promote');
  });
});

describe('progressive delivery — advancing the rollout', () => {
  it('promotes through every stage to fully promoted', () => {
    let r = canary();
    r = advanceRollout(r, healthy, NOW); // 10 -> 50
    expect(r.currentStageIndex).toBe(1);
    expect(currentTrafficSplit(r).toVersion).toBe(50);
    r = advanceRollout(r, healthy, NOW); // 50 -> 100
    expect(r.currentStageIndex).toBe(2);
    r = advanceRollout(r, healthy, NOW); // 100 -> promoted
    expect(r.status).toBe('promoted');
    expect(currentTrafficSplit(r)).toEqual({ toVersion: 100, fromVersion: 0 });
    expect(r.steps).toHaveLength(3);
  });

  it('rolls back on a bad canary and pins traffic to the previous version (tested rollback path)', () => {
    let r = canary();
    r = advanceRollout(r, { requestCount: 100, errorRate: 0.3, p95LatencyMs: 120 }, NOW);
    expect(r.status).toBe('rolled_back');
    expect(currentTrafficSplit(r)).toEqual({ toVersion: 0, fromVersion: 100 });
    expect(r.steps[0].decision).toBe('rollback');
    expect(r.steps[0].reasons[0]).toContain('error rate');
  });

  it('holds in place when a sample is inconclusive', () => {
    let r = canary();
    r = advanceRollout(r, { requestCount: 2, errorRate: 0, p95LatencyMs: 50 }, NOW);
    expect(r.status).toBe('in_progress');
    expect(r.currentStageIndex).toBe(0);
  });

  it('refuses to advance a terminal rollout', () => {
    let r = canary();
    r = advanceRollout(r, { requestCount: 100, errorRate: 0.3, p95LatencyMs: 120 }, NOW);
    expect(() => advanceRollout(r, healthy, NOW)).toThrow(ValidationError);
  });

  it('blue-green validates at 0% then cuts over in one step', () => {
    let r = startRollout({ id: 'r2', tenantId: 't1', strategy: 'blue_green', fromVersion: 'v1', toVersion: 'v2', now: NOW });
    expect(currentTrafficSplit(r).toVersion).toBe(0);
    r = advanceRollout(r, healthy, NOW); // validate -> cutover
    expect(currentTrafficSplit(r).toVersion).toBe(100);
    r = advanceRollout(r, healthy, NOW); // cutover -> promoted
    expect(r.status).toBe('promoted');
  });
});
