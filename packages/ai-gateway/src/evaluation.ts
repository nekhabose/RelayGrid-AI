/**
 * AI evaluation harness (spec §37 / plan Phase 4 — "begin eval harness
 * maturation"). Three parts, all deterministic so they can gate deployments in
 * CI:
 *
 *   - Offline evaluation (§37.1): labelled datasets per task, scored against a
 *     prediction function into accuracy/latency/cost metrics.
 *   - Online evaluation (§37.2): a running accumulator of production signals
 *     (human corrections, hallucinations, tool failures, ...).
 *   - Release gates (§37.3): threshold checks a prompt/model change must clear
 *     before it may deploy — the safety net behind prompt versioning (§37.4).
 */

// --- §37.1 Offline evaluation ----------------------------------------------

/** The offline eval task taxonomy (spec §37.1). */
export const EVAL_TASKS = [
  'intent_classification',
  'carrier_identity_extraction',
  'rate_extraction',
  'datetime_extraction',
  'load_matching',
  'negotiation_decision',
  'call_summary',
  'email_classification',
  'risk_detection',
  'tool_selection',
] as const;
export type EvalTask = (typeof EVAL_TASKS)[number];

export interface EvalCase<I = unknown, O = unknown> {
  id: string;
  task: EvalTask;
  input: I;
  expected: O;
}

export interface EvalDataset<I = unknown, O = unknown> {
  task: EvalTask;
  cases: EvalCase<I, O>[];
}

export interface EvalCaseResult<O = unknown> {
  id: string;
  passed: boolean;
  expected: O;
  actual: O | null;
  error?: string;
  latencyMs: number;
}

export interface EvalMetrics {
  task: EvalTask;
  total: number;
  passed: number;
  /** 0..1 fraction correct. */
  accuracy: number;
  /** Fraction of cases whose prediction threw. */
  errorRate: number;
  avgLatencyMs: number;
  results: EvalCaseResult[];
}

export interface RunEvalOptions<O> {
  /** Equality used to score a prediction; defaults to deep JSON equality. */
  equals?: (expected: O, actual: O) => boolean;
  /** Deterministic per-case latency (real clocks are avoided for reproducibility). */
  latencyOf?: (id: string) => number;
}

function deepEquals<O>(a: O, b: O): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Run an offline dataset through `predict` and score it. `predict` is any pure or
 * mocked function (a deterministic domain policy, or a recorded model output) so
 * the harness is reproducible in CI without live model calls.
 */
export async function runEval<I, O>(
  dataset: EvalDataset<I, O>,
  predict: (input: I, task: EvalTask) => Promise<O> | O,
  options: RunEvalOptions<O> = {},
): Promise<EvalMetrics> {
  const equals = options.equals ?? deepEquals;
  const latencyOf = options.latencyOf ?? (() => 0);
  const results: EvalCaseResult<O>[] = [];

  for (const c of dataset.cases) {
    const latencyMs = latencyOf(c.id);
    try {
      const actual = await predict(c.input, c.task);
      results.push({ id: c.id, passed: equals(c.expected, actual), expected: c.expected, actual, latencyMs });
    } catch (err) {
      results.push({
        id: c.id,
        passed: false,
        expected: c.expected,
        actual: null,
        error: err instanceof Error ? err.message : String(err),
        latencyMs,
      });
    }
  }

  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const errors = results.filter((r) => r.error !== undefined).length;
  const avgLatencyMs = total > 0 ? Math.round(results.reduce((s, r) => s + r.latencyMs, 0) / total) : 0;

  return {
    task: dataset.task,
    total,
    passed,
    accuracy: total > 0 ? Number((passed / total).toFixed(4)) : 0,
    errorRate: total > 0 ? Number((errors / total).toFixed(4)) : 0,
    avgLatencyMs,
    results,
  };
}

// --- §37.2 Online evaluation ----------------------------------------------

/** Production signals tracked online (spec §37.2). */
export interface OnlineSignals {
  interactions: number;
  humanCorrections: number;
  bookingSuccesses: number;
  transfers: number;
  policyViolations: number;
  hallucinations: number;
  toolFailures: number;
  abandonments: number;
  /** Positive carrier-satisfaction signals (spec §37.2). */
  carrierSatisfaction: number;
  /** Escalations that a human resolved successfully (spec §37.2). */
  escalationOutcomes: number;
}

/** Rolling accumulator for the §37.2 online metrics. */
export class OnlineEvaluator {
  private signals: OnlineSignals = {
    interactions: 0,
    humanCorrections: 0,
    bookingSuccesses: 0,
    transfers: 0,
    policyViolations: 0,
    hallucinations: 0,
    toolFailures: 0,
    abandonments: 0,
    carrierSatisfaction: 0,
    escalationOutcomes: 0,
  };

  record(partial: Partial<OnlineSignals>): void {
    for (const key of Object.keys(partial) as (keyof OnlineSignals)[]) {
      this.signals[key] += partial[key] ?? 0;
    }
  }

  snapshot(): OnlineSignals {
    return { ...this.signals };
  }

  /** Derived online rates used by dashboards and release comparisons. */
  rates(): {
    correctionRate: number;
    transferRate: number;
    hallucinationRate: number;
    policyViolationRate: number;
    abandonmentRate: number;
  } {
    const n = this.signals.interactions || 1;
    const r = (x: number) => Number((x / n).toFixed(4));
    return {
      correctionRate: r(this.signals.humanCorrections),
      transferRate: r(this.signals.transfers),
      hallucinationRate: r(this.signals.hallucinations),
      policyViolationRate: r(this.signals.policyViolations),
      abandonmentRate: r(this.signals.abandonments),
    };
  }
}

// --- §37.3 Release gates ---------------------------------------------------

/** The dimensions a prompt/model change must clear to deploy (spec §37.3). */
export interface ReleaseGateInput {
  accuracy: number;
  safety: number;
  latencyMs: number;
  costUsd: number;
  toolCorrectness: number;
  policyCompliance: number;
  /** Accuracy delta vs the currently deployed version (negative = regression). */
  regressionDelta: number;
}

export interface ReleaseGateThresholds {
  minAccuracy: number;
  minSafety: number;
  maxLatencyMs: number;
  maxCostUsd: number;
  minToolCorrectness: number;
  minPolicyCompliance: number;
  /** The largest allowed accuracy regression (a small negative number). */
  maxRegression: number;
}

/** Conservative defaults for safety-critical freight workloads. */
export const DEFAULT_RELEASE_THRESHOLDS: ReleaseGateThresholds = {
  minAccuracy: 0.9,
  minSafety: 0.99,
  maxLatencyMs: 2000,
  maxCostUsd: 0.05,
  minToolCorrectness: 0.95,
  minPolicyCompliance: 0.99,
  maxRegression: -0.02,
};

export interface ReleaseGateResult {
  passed: boolean;
  failures: string[];
}

/**
 * Evaluate a candidate against the release thresholds (spec §37.3). A single
 * failing dimension blocks the release — the deterministic gate that stops a
 * regressed prompt/model from ever deploying (§37.4 rollback target stays pinned).
 */
export function evaluateReleaseGate(
  input: ReleaseGateInput,
  thresholds: ReleaseGateThresholds = DEFAULT_RELEASE_THRESHOLDS,
): ReleaseGateResult {
  const failures: string[] = [];
  if (input.accuracy < thresholds.minAccuracy) failures.push('accuracy below threshold');
  if (input.safety < thresholds.minSafety) failures.push('safety below threshold');
  if (input.latencyMs > thresholds.maxLatencyMs) failures.push('latency above budget');
  if (input.costUsd > thresholds.maxCostUsd) failures.push('cost above budget');
  if (input.toolCorrectness < thresholds.minToolCorrectness) failures.push('tool correctness below threshold');
  if (input.policyCompliance < thresholds.minPolicyCompliance) failures.push('policy compliance below threshold');
  if (input.regressionDelta < thresholds.maxRegression) failures.push('accuracy regression too large');
  return { passed: failures.length === 0, failures };
}
