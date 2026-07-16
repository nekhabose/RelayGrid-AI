#!/usr/bin/env node
/**
 * Hermetic end-to-end proof for Phase G3 (exit gate). Boots the RelayGrid API
 * (in-memory backend, real JWT auth) AND the built Next.js console, then drives
 * the two exit-gate journeys ENTIRELY THROUGH THE WEB TIER — the console's own
 * login route, its BFF proxy (the exact path its client components use), and its
 * server-rendered pages. The API is never curled directly.
 *
 *   1. Broker covers a load: sign in → onboard carrier → post capacity → create
 *      load → advance → match → BOOK. Then the SSR load board renders it.
 *   2. Compliance decides a fraud case: assess a carrier (fails authority → opens
 *      a case) → list the queue → BLOCK it. Then the SSR fraud page renders it.
 *
 * No vendor accounts, no database — reproducible anywhere Node + a build exist.
 * Exit non-zero on any failure.
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const WEB_DIR = resolve(HERE, '..');
const NEXT_BIN = createRequire(import.meta.url).resolve('next/dist/bin/next', { paths: [WEB_DIR] });
const SECRET = 'relaygrid-e2e-secret-0123456789abcdef';
const API_PORT = 3011;
const WEB_PORT = 3111;
const API = `http://localhost:${API_PORT}`;
const WEB = `http://localhost:${WEB_PORT}`;

let PASS = 0;
let FAIL = 0;
const procs = [];

function check(name, ok, detail = '') {
  if (ok) {
    console.log(`  ok    ${name}`);
    PASS++;
  } else {
    console.log(`  FAIL  ${name} ${detail}`);
    FAIL++;
  }
}

function start(name, cmd, args, env, cwd = ROOT) {
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(p);
  const tag = (buf) =>
    buf
      .toString()
      .split('\n')
      .filter(Boolean)
      .forEach((l) => process.env.E2E_VERBOSE && console.log(`  [${name}] ${l}`));
  p.stdout.on('data', tag);
  p.stderr.on('data', tag);
  return p;
}

async function waitFor(url, name, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { redirect: 'manual' });
      if (res.status > 0) return true;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error(`${name} did not become ready at ${url}`);
}

function teardown() {
  for (const p of procs) {
    try {
      p.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
}

// ---- a tiny cookie jar so we drive the console exactly like a browser ----
let cookie = '';
async function web(path, init = {}) {
  const headers = { ...(init.headers ?? {}) };
  if (cookie) headers.cookie = cookie;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${WEB}${path}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    redirect: 'manual',
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  for (const c of setCookie) {
    const [pair] = c.split(';');
    if (pair.startsWith('rg_session=')) cookie = pair;
  }
  return res;
}
async function rg(apiPath, init = {}) {
  const res = await web(`/api/rg${apiPath}`, init);
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function main() {
  console.log('Phase G3 UI end-to-end (through the console, no direct API curl)');

  start('api', 'node', ['apps/api/dist/main.js'], {
    NODE_ENV: 'development',
    API_PORT: String(API_PORT),
    REPOSITORY_BACKEND: 'memory',
    EVENT_BACKEND: 'memory',
    WORKFLOW_BACKEND: 'memory',
    AUTH_MODE: 'jwt',
    AUTH_JWT_ALG: 'HS256',
    AUTH_JWT_SECRET: SECRET,
    CORS_ALLOWED_ORIGINS: WEB,
    LOG_LEVEL: 'error',
  });
  start(
    'web',
    'node',
    [NEXT_BIN, 'start', '-p', String(WEB_PORT)],
    {
      NODE_ENV: 'production',
      API_BASE_URL: API,
      WEB_DEV_LOGIN: 'true',
      WEB_DEV_JWT_SECRET: SECRET,
      WEB_DEFAULT_TENANT_ID: '11111111-1111-1111-1111-111111111111',
    },
    WEB_DIR,
  );

  await waitFor(`${API}/health`, 'api');
  await waitFor(`${WEB}/login`, 'web');

  // --- Auth: unauthenticated proxy call is rejected by the console ---
  const anon = await rg('/v1/loads');
  check('unauthenticated BFF call -> 401', anon.status === 401, `(got ${anon.status})`);

  // --- Sign in as org owner (holds the whole surface) via the real login route ---
  const login = await web('/api/session', { body: { persona: 'org-owner' } });
  check('login mints a session', login.status === 200 && cookie.startsWith('rg_session='), `(status ${login.status})`);

  // ================= Journey 1: cover a load through the UI =================
  const carrier = await rg('/v1/carriers', {
    body: { legalName: 'E2E Freight', mcNumber: `9${Math.floor(Math.random() * 900000 + 100000)}`, equipmentTypes: ['dry_van'], operatingStates: ['IL', 'TX'], preferred: true },
  });
  check('carrier created via BFF', carrier.status === 201 && !!carrier.data?.carrierId, `(status ${carrier.status})`);
  const carrierId = carrier.data?.carrierId;

  const now = Date.now();
  const iso = (ms) => new Date(now + ms).toISOString();
  const avail = await rg('/v1/availability', {
    body: {
      carrierId,
      equipment: 'dry_van',
      originCity: 'Chicago',
      originState: 'IL',
      lat: 41.9,
      lng: -87.7,
      availableFrom: iso(-3600e3),
      availableUntil: iso(48 * 3600e3),
      postedAt: iso(-300e3),
      expiresAt: iso(6 * 3600e3),
    },
  });
  check('availability posted via BFF', avail.status === 201 && !!avail.data?.availabilityId, `(status ${avail.status})`);
  const availabilityId = avail.data?.availabilityId;

  const ref = `E2E-${now % 100000}`;
  const load = await rg('/v1/loads', {
    body: {
      reference: ref,
      equipment: 'dry_van',
      commodity: 'palletized freight',
      weightLbs: 40000,
      pickup: { city: 'Chicago', state: 'IL', lat: 41.85, lng: -87.65, windowStart: iso(24 * 3600e3), windowEnd: iso(36 * 3600e3) },
      delivery: { city: 'Dallas', state: 'TX', lat: 32.78, lng: -96.8, windowStart: iso(72 * 3600e3), windowEnd: iso(80 * 3600e3) },
      targetRateUsd: 1800,
      maxRateUsd: 2400,
    },
  });
  check('load created via BFF', load.status === 201 && !!load.data?.loadId, `(status ${load.status})`);
  const loadId = load.data?.loadId;

  for (const to of ['validating', 'open', 'matching', 'sourcing', 'negotiating']) {
    await rg(`/v1/loads/${loadId}/transition`, { body: { to } });
  }
  const matches = await rg(`/v1/loads/${loadId}/matches`, { method: 'POST' });
  const eligible = Array.isArray(matches.data) ? matches.data.filter((m) => m.eligible) : [];
  check('matching returns an eligible carrier', matches.status === 200 && eligible.length >= 1, `(eligible ${eligible.length})`);

  const top = eligible[0];
  const booking = await rg('/v1/bookings', {
    body: {
      loadId,
      availabilityId,
      carrierId,
      carrierName: 'E2E Freight',
      carrierMc: carrier.data?.mcNumber ?? '999999',
      brokerName: 'RelayGrid',
      agreedRateUsd: Math.round((top?.recommendedOffer?.cents ?? 200000) / 100),
    },
  });
  check('load BOOKED through the UI tier', booking.status === 201 && !!booking.data?.bookingId, `(status ${booking.status})`);

  // Double-booking the same truck is impossible even through the console.
  const dupLoad = await rg('/v1/loads', {
    body: {
      reference: `${ref}-DUP`,
      equipment: 'dry_van',
      commodity: 'palletized freight',
      weightLbs: 40000,
      pickup: { city: 'Chicago', state: 'IL', lat: 41.85, lng: -87.65, windowStart: iso(24 * 3600e3), windowEnd: iso(36 * 3600e3) },
      delivery: { city: 'Dallas', state: 'TX', lat: 32.78, lng: -96.8, windowStart: iso(72 * 3600e3), windowEnd: iso(80 * 3600e3) },
      targetRateUsd: 1800,
      maxRateUsd: 2400,
    },
  });
  for (const to of ['validating', 'open', 'matching', 'sourcing', 'negotiating']) {
    await rg(`/v1/loads/${dupLoad.data.loadId}/transition`, { body: { to } });
  }
  const dupBook = await rg('/v1/bookings', {
    body: { loadId: dupLoad.data.loadId, availabilityId, carrierId, carrierName: 'E2E Freight', carrierMc: '999999', brokerName: 'RelayGrid', agreedRateUsd: 2000 },
  });
  check('double-booking the same truck -> 409', dupBook.status === 409, `(status ${dupBook.status})`);

  // SSR proof: the load board page renders the live load, the dashboard shows the booking.
  const boardHtml = await (await web('/broker/loads')).text();
  check('load board SSR renders the live load', boardHtml.includes(ref), '(reference missing from HTML)');
  const dashHtml = await (await web('/broker')).text();
  check('dashboard SSR renders "Booked" stat', /Booked/.test(dashHtml) && dashHtml.includes('Broker dashboard'), '(dashboard render)');

  // ================= Journey 2: decide a fraud case through the UI =================
  const assess = await rg('/v1/fraud/assessments', {
    body: {
      carrierId,
      verification: {
        mcVerified: true,
        dotVerified: true,
        authorityActive: false, // fails the operating-authority check -> opens a case
        insuranceValid: true,
        safetyRating: 'satisfactory',
        contactVerified: true,
        addressVerified: true,
        emailDomainAgeDays: 900,
        phoneOwnershipVerified: true,
        bankChangeRequested: false,
        factoringVerified: true,
      },
    },
  });
  const caseId = assess.data?.caseId;
  check('assessment opens a fraud case', assess.status === 200 && !!caseId, `(status ${assess.status})`);

  const cases = await rg('/v1/fraud/cases');
  check('fraud queue lists the open case', Array.isArray(cases.data) && cases.data.some((c) => c.id === caseId), '(case not in queue)');

  const decision = await rg(`/v1/fraud/cases/${caseId}/decision`, { body: { decision: 'block', notes: 'authority revoked (e2e)' } });
  check('compliance BLOCKS the case through the UI tier', decision.status === 200, `(status ${decision.status})`);

  const redecide = await rg(`/v1/fraud/cases/${caseId}/decision`, { body: { decision: 'clear' } });
  check('re-deciding a closed case -> 409', redecide.status === 409, `(status ${redecide.status})`);

  const fraudHtml = await (await web('/compliance/fraud')).text();
  check('fraud page SSR renders the queue', fraudHtml.includes('Fraud review queue'), '(fraud page render)');

  // --- Phase G4: DR made real + observability surfaces through the console ---
  const drill = await rg('/v1/enterprise/sla/dr-drill', {
    body: { replicationLagMinutes: 2, measuredRtoMinutes: 12, healthyRegions: ['us-east-1', 'us-west-2'] },
  });
  check('DR drill recorded via BFF -> 201', drill.status === 201, `(status ${drill.status})`);
  const posture = await rg('/v1/enterprise/sla/dr-posture', {
    body: { target: { rpoMinutes: 5, rtoMinutes: 30, minHealthyRegions: 2 } },
  });
  check(
    'DR posture READY after a measured drill',
    posture.status === 200 && posture.data?.readiness?.level === 'ready',
    `(level ${posture.data?.readiness?.level})`,
  );
  const aiTel = await rg('/v1/enterprise/ai/telemetry');
  check('AI telemetry reports the wired gateway', aiTel.status === 200 && aiTel.data?.wired === true, `(status ${aiTel.status})`);
  const obsHtml = await (await web('/admin/observability')).text();
  check('observability page SSR renders', obsHtml.includes('Observability &amp; SLO') || obsHtml.includes('Observability'), '(obs page render)');
  const retHtml = await (await web('/admin/retention')).text();
  check('retention page SSR renders', retHtml.includes('Data retention'), '(retention page render)');

  // --- Phase G5: launch readiness + progressive delivery through the console ---
  // Pilot backfill through the BFF (idempotent).
  const backfill = await rg('/v1/enterprise/launch/backfill', {
    body: {
      label: 'e2e-pilot',
      carriers: [{ idempotencyKey: 'e2e:carrier:1', legalName: 'E2E Freight', mcNumber: '555555', equipmentTypes: ['dry_van'], operatingStates: ['IL', 'TX'], preferred: true }],
    },
  });
  check('pilot backfill via BFF -> 201', backfill.status === 201 && backfill.data?.carriersCreated === 1, `(status ${backfill.status})`);
  // Start a canary rollout and roll it back (the tested rollback path) through the BFF.
  const rollout = await rg('/v1/enterprise/launch/rollouts', {
    body: { strategy: 'canary', fromVersion: 'v1.0.0', toVersion: 'v1.1.0' },
  });
  check('rollout started via BFF -> 201', rollout.status === 201 && Boolean(rollout.data?.id), `(status ${rollout.status})`);
  const step = await rg(`/v1/enterprise/launch/rollouts/${rollout.data?.id}/steps`, {
    body: { requestCount: 200, errorRate: 0.4, p95LatencyMs: 120 },
  });
  check('bad canary rolls back via BFF', step.status === 200 && step.data?.status === 'rolled_back', `(status ${step.data?.status})`);
  // Go/no-go and the launch page SSR.
  const readiness = await rg('/v1/enterprise/launch/readiness');
  check('launch readiness has no blockers', readiness.status === 200 && Array.isArray(readiness.data?.blockers) && readiness.data.blockers.length === 0, `(decision ${readiness.data?.decision})`);
  const launchHtml = await (await web('/admin/launch')).text();
  check('launch readiness page SSR renders', launchHtml.includes('Launch readiness'), '(launch page render)');

  console.log('-------------------------------------------');
  console.log(`PASS=${PASS} FAIL=${FAIL}`);
}

main()
  .catch((err) => {
    console.error('e2e error:', err.message);
    FAIL++;
  })
  .finally(() => {
    teardown();
    // Give child processes a tick to die before exit.
    setTimeout(() => process.exit(FAIL === 0 ? 0 : 1), 300);
  });
