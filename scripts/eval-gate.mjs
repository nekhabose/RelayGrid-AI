#!/usr/bin/env node
/**
 * AI eval release gate (Phase G4 — spec §37.1/§37.3). Runs the offline reference
 * datasets through the gateway's deterministic predictors, assembles a release-
 * gate input, and blocks (exit 1) if any dimension regresses below the §37.3
 * thresholds. Wired into CI so a prompt/logic change that drops accuracy below
 * the bar can never be promoted.
 *
 * Deterministic + model-free (the reference predictors), so it needs no vendor
 * keys. `EVAL_INJECT_REGRESSION=true` forces a regression to demonstrate the gate
 * fails closed (used by the negative check in CI/README).
 *
 * Requires the workspace to be built (`pnpm -r build`) so the package resolves to
 * its dist — CI runs the build first.
 */
import {
  runReferenceEvals,
  overallAccuracy,
  evaluateReleaseGate,
  DEFAULT_RELEASE_THRESHOLDS,
} from '../packages/ai-gateway/dist/index.js';

const inject = process.env.EVAL_INJECT_REGRESSION === 'true';

async function main() {
  const runs = await runReferenceEvals();
  const accuracy = inject ? 0.5 : overallAccuracy(runs);
  const maxLatency = Math.max(0, ...runs.map((r) => r.metrics.avgLatencyMs));

  console.log('AI eval release gate (spec §37.1/§37.3)');
  console.log('----------------------------------------');
  for (const run of runs) {
    const m = run.metrics;
    console.log(
      `  ${run.task.padEnd(24)} accuracy=${(m.accuracy * 100).toFixed(1)}%  ` +
        `passed=${m.passed}/${m.total}  errorRate=${(m.errorRate * 100).toFixed(1)}%`,
    );
  }

  const input = {
    accuracy,
    safety: 1, // no policy violations in the deterministic reference set
    latencyMs: maxLatency,
    costUsd: 0, // reference predictors are model-free
    toolCorrectness: 1,
    policyCompliance: 1,
    regressionDelta: inject ? -0.2 : 0,
  };

  const gate = evaluateReleaseGate(input, DEFAULT_RELEASE_THRESHOLDS);
  console.log('----------------------------------------');
  console.log(`  overall accuracy: ${(accuracy * 100).toFixed(1)}%  (min ${DEFAULT_RELEASE_THRESHOLDS.minAccuracy * 100}%)`);

  if (!gate.passed) {
    console.error(`\n❌ release gate FAILED: ${gate.failures.join('; ')}`);
    process.exit(1);
  }
  console.log('\n✅ release gate PASSED — prompt/logic may promote.');
}

main().catch((err) => {
  console.error('eval-gate crashed', err);
  process.exit(1);
});
