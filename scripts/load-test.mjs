#!/usr/bin/env node
/**
 * Load test (Phase G4 — spec §34.1 scale, §34.2 response targets). Boots the API
 * (in-memory backend, real JWT auth) on a private port and drives concurrent
 * read + write traffic, measuring p50/p95/p99 latency and throughput. Asserts the
 * §34.2 SLOs (reads < 300ms p95, writes < 500ms p95) and exits non-zero if a
 * budget is breached — so a performance regression fails the run.
 *
 * Dependency-free (node http + crypto JWT minting, like scripts/smoke.sh),
 * reproducible anywhere Node + a build exist. Tunable via env:
 *   LOAD_READS (default 2000), LOAD_WRITES (500), LOAD_CONCURRENCY (50).
 */
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SECRET = 'relaygrid-load-secret-0123456789abcdef';
const PORT = Number(process.env.LOAD_API_PORT ?? 3021);
const BASE = `http://127.0.0.1:${PORT}`;
const TENANT = '11111111-1111-1111-1111-111111111111';
const READS = Number(process.env.LOAD_READS ?? 2000);
const WRITES = Number(process.env.LOAD_WRITES ?? 500);
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY ?? 50);

const b64 = (buf) => Buffer.from(buf).toString('base64url');
function jwt(sub, roles) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64(JSON.stringify({ sub, tenant_id: TENANT, roles, iat: now, exp: now + 3600 }));
  const sig = createHmac('sha256', SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}
const TOKEN = jwt('load-user', ['org_owner']);

const procs = [];
function teardown() {
  for (const p of procs) {
    try {
      p.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
}

async function waitFor(url, tries = 100) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${url}`);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

/** Run `total` tasks with a bounded concurrency pool; collect latencies. */
async function drive(total, task) {
  const latencies = [];
  let errors = 0;
  let next = 0;
  const started = Date.now();
  async function worker() {
    while (next < total) {
      const i = next++;
      const t0 = performance.now();
      try {
        const ok = await task(i);
        if (!ok) errors += 1;
      } catch {
        errors += 1;
      }
      latencies.push(performance.now() - t0);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const wallMs = Date.now() - started;
  latencies.sort((a, b) => a - b);
  return {
    count: total,
    errors,
    wallMs,
    rps: Math.round((total / wallMs) * 1000),
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    p99: percentile(latencies, 99),
  };
}

async function readTask() {
  const res = await fetch(`${BASE}/v1/loads`, { headers: { authorization: `Bearer ${TOKEN}` } });
  return res.ok;
}

let created = 0;
async function writeTask(i) {
  const res = await fetch(`${BASE}/v1/loads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      reference: `LOAD-${Date.now()}-${i}`,
      equipment: 'dry_van',
      commodity: 'general',
      weightLbs: 20000,
      pickup: {
        city: 'Dallas',
        state: 'TX',
        lat: 32.7767,
        lng: -96.797,
        windowStart: '2026-08-01T08:00:00.000Z',
        windowEnd: '2026-08-01T12:00:00.000Z',
      },
      delivery: {
        city: 'Atlanta',
        state: 'GA',
        lat: 33.749,
        lng: -84.388,
        windowStart: '2026-08-03T08:00:00.000Z',
        windowEnd: '2026-08-03T18:00:00.000Z',
      },
      targetRateUsd: 2100,
      maxRateUsd: 2400,
      distanceMiles: 780,
    }),
  });
  if (res.ok) created += 1;
  // 2xx (created) or 4xx (validation) are both "handled"; only 5xx is an error.
  return res.status < 500;
}

function report(name, r, budgetP95) {
  const ok = r.errors === 0 && r.p95 <= budgetP95;
  const flag = ok ? 'ok  ' : 'FAIL';
  console.log(
    `  ${flag}  ${name.padEnd(7)} n=${r.count} rps=${r.rps} ` +
      `p50=${r.p50.toFixed(1)}ms p95=${r.p95.toFixed(1)}ms p99=${r.p99.toFixed(1)}ms ` +
      `errors=${r.errors} (budget p95<=${budgetP95}ms)`,
  );
  return ok;
}

async function main() {
  console.log('RelayGrid load test (spec §34.1/§34.2)');
  spawn('node', ['apps/api/dist/main.js'], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      NODE_ENV: 'development',
      API_PORT: String(PORT),
      REPOSITORY_BACKEND: 'memory',
      AUTH_MODE: 'jwt',
      AUTH_JWT_ALG: 'HS256',
      AUTH_JWT_SECRET: SECRET,
      RATE_LIMIT_MAX: '1000000',
      METRICS_ENABLED: 'true',
      LOG_LEVEL: 'error',
    },
  }).on('spawn', function () {
    procs.push(this);
  });

  await waitFor(`${BASE}/health`);
  // Warm up (JIT, first-hit allocation) before measuring.
  await drive(200, readTask);

  const writes = await drive(WRITES, writeTask);
  const reads = await drive(READS, readTask);

  console.log('----------------------------------------');
  const readsOk = report('reads', reads, 300); // §34.2 reads < 300ms p95
  const writesOk = report('writes', writes, 500); // §34.2 writes < 500ms p95
  console.log('----------------------------------------');
  console.log(`  loads created: ${created}`);

  // Verify /metrics captured the traffic (RED signals present).
  const metricsRes = await fetch(`${BASE}/metrics`);
  const metricsText = await metricsRes.text();
  const metricsOk = metricsText.includes('relaygrid_http_requests_total');
  console.log(`  ${metricsOk ? 'ok  ' : 'FAIL'}  /metrics exposes RED signals`);

  teardown();
  if (readsOk && writesOk && metricsOk) {
    console.log('\n✅ load test PASSED — SLOs green.');
    process.exit(0);
  }
  console.error('\n❌ load test FAILED — an SLO budget was breached.');
  process.exit(1);
}

main().catch((err) => {
  console.error('load-test crashed', err);
  teardown();
  process.exit(1);
});
