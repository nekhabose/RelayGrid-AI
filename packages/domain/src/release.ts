import { ValidationError } from '@relaygrid/contracts';

/**
 * Progressive delivery (Phase G5 — launch readiness). Pure, DETERMINISTIC rollout
 * logic: given a health sample observed after a stage and the promotion gate, decide
 * whether to promote to the next stage, hold for more data, or roll back. No model
 * decides a production cutover — an operator (or the CI pipeline) can reproduce every
 * promote/rollback verdict from the numbers, which is exactly what makes the rollback
 * path *testable* rather than hoped-for.
 *
 * Two strategies share the same gate:
 *   - `canary`     — shift traffic in weighted stages (e.g. 10% → 50% → 100%), gating
 *                    each step on the canary fleet's health.
 *   - `blue_green` — validate the idle ("green") fleet at 0% live traffic, then cut
 *                    100% over in one step; a bad sample rolls back to "blue".
 */

export type RolloutStrategy = 'canary' | 'blue_green';

export interface RolloutStage {
  /** Human-readable stage name (e.g. `canary`, `ramp`, `full`). */
  name: string;
  /** Percentage of production traffic routed to the new version at this stage. */
  trafficPercent: number;
}

/**
 * The promotion gate — the health ceiling the new version must stay under to earn the
 * next stage. Mirrors the RED signals RelayGrid exports at `/metrics` (Phase G4), so a
 * real rollout wires these thresholds straight to the canary fleet's scrape.
 */
export interface RolloutGate {
  /** Max tolerated error rate (fraction 0..1) on the new version. */
  maxErrorRate: number;
  /** Max tolerated p95 request latency (ms) on the new version. */
  maxP95LatencyMs: number;
  /** Minimum request count before a sample is trusted (avoids promoting on noise). */
  minRequests: number;
}

/** A health observation of the new version after a stage has soaked. */
export interface HealthSample {
  requestCount: number;
  errorRate: number;
  p95LatencyMs: number;
}

export type RolloutStatus = 'in_progress' | 'promoted' | 'rolled_back';
export type StepDecision = 'promote' | 'hold' | 'rollback';

export interface RolloutStep {
  stage: string;
  decision: StepDecision;
  sample: HealthSample;
  reasons: string[];
  at: string;
}

export interface RolloutState {
  id: string;
  tenantId: string;
  strategy: RolloutStrategy;
  fromVersion: string;
  toVersion: string;
  stages: RolloutStage[];
  gate: RolloutGate;
  currentStageIndex: number;
  status: RolloutStatus;
  steps: RolloutStep[];
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** Canonical stage ladders per strategy. */
export function defaultStages(strategy: RolloutStrategy): RolloutStage[] {
  if (strategy === 'blue_green') {
    return [
      { name: 'validate', trafficPercent: 0 },
      { name: 'cutover', trafficPercent: 100 },
    ];
  }
  return [
    { name: 'canary', trafficPercent: 10 },
    { name: 'ramp', trafficPercent: 50 },
    { name: 'full', trafficPercent: 100 },
  ];
}

const DEFAULT_GATE: RolloutGate = { maxErrorRate: 0.02, maxP95LatencyMs: 500, minRequests: 20 };

export interface StartRolloutInput {
  id: string;
  tenantId: string;
  strategy: RolloutStrategy;
  fromVersion: string;
  toVersion: string;
  gate?: Partial<RolloutGate>;
  stages?: RolloutStage[];
  now: string;
}

export function startRollout(input: StartRolloutInput): RolloutState {
  const errors: string[] = [];
  if (!input.fromVersion) errors.push('fromVersion is required');
  if (!input.toVersion) errors.push('toVersion is required');
  if (input.fromVersion && input.fromVersion === input.toVersion) {
    errors.push('toVersion must differ from fromVersion');
  }
  const stages = input.stages ?? defaultStages(input.strategy);
  if (stages.length === 0) errors.push('a rollout needs at least one stage');
  if (stages.some((s) => s.trafficPercent < 0 || s.trafficPercent > 100)) {
    errors.push('stage trafficPercent must be within 0..100');
  }
  const finalStage = stages[stages.length - 1];
  if (finalStage && finalStage.trafficPercent !== 100) {
    errors.push('the final stage must route 100% of traffic');
  }
  const gate = { ...DEFAULT_GATE, ...input.gate };
  if (gate.maxErrorRate < 0 || gate.maxErrorRate > 1) errors.push('maxErrorRate must be a fraction in [0,1]');
  if (gate.maxP95LatencyMs <= 0) errors.push('maxP95LatencyMs must be positive');
  if (gate.minRequests < 0) errors.push('minRequests must be non-negative');
  if (errors.length) throw new ValidationError('rollout failed validation', errors);

  return {
    id: input.id,
    tenantId: input.tenantId,
    strategy: input.strategy,
    fromVersion: input.fromVersion,
    toVersion: input.toVersion,
    stages,
    gate,
    currentStageIndex: 0,
    status: 'in_progress',
    steps: [],
    createdAt: input.now,
    updatedAt: input.now,
    version: 1,
  };
}

/**
 * The gate evaluation — pure. Insufficient traffic → `hold` (never promote on noise);
 * a breached error-rate or latency ceiling → `rollback`; otherwise → `promote`.
 */
export function evaluateStep(gate: RolloutGate, sample: HealthSample): { decision: StepDecision; reasons: string[] } {
  const reasons: string[] = [];
  if (sample.requestCount < gate.minRequests) {
    return {
      decision: 'hold',
      reasons: [`insufficient traffic: ${sample.requestCount} < ${gate.minRequests} requests`],
    };
  }
  if (sample.errorRate > gate.maxErrorRate) {
    reasons.push(`error rate ${(sample.errorRate * 100).toFixed(2)}% > ${(gate.maxErrorRate * 100).toFixed(2)}%`);
  }
  if (sample.p95LatencyMs > gate.maxP95LatencyMs) {
    reasons.push(`p95 latency ${sample.p95LatencyMs}ms > ${gate.maxP95LatencyMs}ms`);
  }
  if (reasons.length) return { decision: 'rollback', reasons };
  return { decision: 'promote', reasons: ['within gate'] };
}

/**
 * Advance a rollout by one observed step (pure state transition). A `promote` on the
 * last stage completes the rollout (`promoted`); a `rollback` terminates it
 * (`rolled_back`) and pins traffic back to `fromVersion`; a `hold` stays put. A step on
 * an already-terminal rollout is rejected.
 */
export function advanceRollout(state: RolloutState, sample: HealthSample, now: string): RolloutState {
  if (state.status !== 'in_progress') {
    throw new ValidationError('rollout is not in progress', [`status is ${state.status}`]);
  }
  const stage = state.stages[state.currentStageIndex];
  if (!stage) throw new ValidationError('rollout has no active stage', [`stage index ${state.currentStageIndex}`]);
  const { decision, reasons } = evaluateStep(state.gate, sample);
  const step: RolloutStep = { stage: stage.name, decision, sample, reasons, at: now };
  const steps = [...state.steps, step];

  let status: RolloutStatus = 'in_progress';
  let currentStageIndex = state.currentStageIndex;
  if (decision === 'rollback') {
    status = 'rolled_back';
  } else if (decision === 'promote') {
    if (state.currentStageIndex >= state.stages.length - 1) {
      status = 'promoted';
    } else {
      currentStageIndex = state.currentStageIndex + 1;
    }
  }

  return { ...state, currentStageIndex, status, steps, updatedAt: now, version: state.version + 1 };
}

/** The live traffic split a rollout describes right now (for a router / load balancer). */
export function currentTrafficSplit(state: RolloutState): { toVersion: number; fromVersion: number } {
  if (state.status === 'promoted') return { toVersion: 100, fromVersion: 0 };
  if (state.status === 'rolled_back') return { toVersion: 0, fromVersion: 100 };
  const pct = state.stages[state.currentStageIndex]?.trafficPercent ?? 0;
  return { toVersion: pct, fromVersion: 100 - pct };
}
