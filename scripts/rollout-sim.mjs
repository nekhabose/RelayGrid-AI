#!/usr/bin/env node
// Progressive-delivery rollback simulator (Phase G5). Drives the REAL domain rollout
// state machine (packages/domain/src/release.ts) through a healthy canary and a bad
// canary, asserting that a breached health gate rolls back automatically and pins traffic
// to the previous version. This is the "tested rollback path" the launch gate requires —
// proven with zero infrastructure, wired into CI.
//
// Requires a prior `pnpm -r build` (imports from built dist), like eval-gate.mjs.
import { startRollout, advanceRollout, currentTrafficSplit } from '../packages/domain/dist/index.js';

const NOW = '2026-07-15T00:00:00.000Z';
let pass = 0;
let fail = 0;
function check(name, ok) {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}`);
  if (ok) pass += 1;
  else fail += 1;
}

// 1. A healthy canary promotes through every stage to 100%.
{
  let r = startRollout({ id: 'sim-good', tenantId: 't', strategy: 'canary', fromVersion: 'v1', toVersion: 'v2', now: NOW });
  const healthy = { requestCount: 200, errorRate: 0.002, p95LatencyMs: 140 };
  r = advanceRollout(r, healthy, NOW);
  r = advanceRollout(r, healthy, NOW);
  r = advanceRollout(r, healthy, NOW);
  check('healthy canary promotes to 100%', r.status === 'promoted' && currentTrafficSplit(r).toVersion === 100);
}

// 2. A bad canary rolls back on the first breached sample and pins traffic to v1.
{
  let r = startRollout({ id: 'sim-bad', tenantId: 't', strategy: 'canary', fromVersion: 'v1', toVersion: 'v2', now: NOW });
  const bad = { requestCount: 200, errorRate: 0.35, p95LatencyMs: 140 };
  r = advanceRollout(r, bad, NOW);
  const split = currentTrafficSplit(r);
  check('bad canary rolls back', r.status === 'rolled_back');
  check('rollback pins 100% to the previous version', split.fromVersion === 100 && split.toVersion === 0);
  check('rollback records a reason', r.steps[0]?.decision === 'rollback' && r.steps[0].reasons.length > 0);
}

// 3. A latency breach also rolls back (not just error rate).
{
  let r = startRollout({ id: 'sim-lat', tenantId: 't', strategy: 'blue_green', fromVersion: 'v1', toVersion: 'v2', now: NOW });
  r = advanceRollout(r, { requestCount: 200, errorRate: 0.0, p95LatencyMs: 9000 }, NOW);
  check('blue-green rolls back on a latency breach', r.status === 'rolled_back');
}

console.log(`\nPASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
