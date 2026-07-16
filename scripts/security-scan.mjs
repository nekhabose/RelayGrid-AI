#!/usr/bin/env node
/**
 * Security posture scan (Phase G5 — security review sign-off). A headless gate that boots
 * the real API and asserts the production hardening holds over the wire — the executable
 * companion to SECURITY.md. Exits non-zero if any control regresses, so it can gate a
 * release. Dependency-free; requires a prior `pnpm -r build`.
 *
 * Checks:
 *   1. fail-fast config — the API REFUSES to boot with AUTH_MODE=mock in production
 *      (forgeable identity can never ship);
 *   2. unauthenticated + forged/unsigned tokens are rejected (401), a valid one passes;
 *   3. the hardening headers are present and X-Powered-By is stripped;
 *   4. the rate limiter returns 429 past the window max;
 *   5. /health is public but a business route requires auth.
 */
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SECRET = 'relaygrid-secscan-secret-0123456789abcdef';
const PORT = Number(process.env.SECSCAN_API_PORT ?? 3051);
const BASE = `http://127.0.0.1:${PORT}`;
const TENANT = '44444444-4444-4444-4444-444444444444';

const b64 = (buf) => Buffer.from(buf).toString('base64url');
function jwt(sub, roles, secret = SECRET) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64(JSON.stringify({ sub, tenant_id: TENANT, roles, iat: now, exp: now + 3600 }));
  const sig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (ok) pass += 1;
  else fail += 1;
}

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

function bootApi(env, port) {
  const child = spawn('node', ['apps/api/dist/main.js'], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...process.env, API_PORT: String(port), LOG_LEVEL: 'silent', ...env },
  });
  procs.push(child);
  return child;
}

async function waitFor(url, tries = 80) {
  for (let i = 0; i < tries; i += 1) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  return false;
}

async function main() {
  console.log('RelayGrid security posture scan (Phase G5)\n');

  // 1. Fail-fast: AUTH_MODE=mock in production must refuse to boot.
  const insecure = bootApi({ NODE_ENV: 'production', AUTH_MODE: 'mock', REPOSITORY_BACKEND: 'memory' }, PORT + 10);
  const insecureExit = await new Promise((res) => insecure.on('exit', (code) => res(code)));
  check('fail-fast: AUTH_MODE=mock is rejected in production', insecureExit !== 0, `exit=${insecureExit}`);

  // 2. Boot securely.
  bootApi(
    { NODE_ENV: 'production', REPOSITORY_BACKEND: 'memory', AUTH_MODE: 'jwt', AUTH_JWT_ALG: 'HS256', AUTH_JWT_SECRET: SECRET, RATE_LIMIT_MAX: '20', RATE_LIMIT_WINDOW_MS: '60000' },
    PORT,
  );
  const up = await waitFor(`${BASE}/health`);
  check('API boots with a secure (JWT) configuration', up);
  if (!up) {
    teardown();
    console.log(`\nPASS=${pass} FAIL=${fail}`);
    process.exit(1);
  }

  // 3. Auth: unauthenticated / forged / unsigned rejected; valid passes.
  const noAuth = await fetch(`${BASE}/v1/loads`);
  check('unauthenticated business route -> 401', noAuth.status === 401, `got ${noAuth.status}`);

  const forged = jwt('attacker', ['org_owner'], 'the-wrong-secret');
  const forgedRes = await fetch(`${BASE}/v1/loads`, { headers: { authorization: `Bearer ${forged}` } });
  check('forged (wrong-signature) token -> 401', forgedRes.status === 401, `got ${forgedRes.status}`);

  const unsigned = `${b64(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64(JSON.stringify({ sub: 'x', tenant_id: TENANT, roles: ['org_owner'] }))}.`;
  const unsignedRes = await fetch(`${BASE}/v1/loads`, { headers: { authorization: `Bearer ${unsigned}` } });
  check('unsigned (alg:none) token -> 401', unsignedRes.status === 401, `got ${unsignedRes.status}`);

  const valid = jwt('u1', ['org_owner']);
  const validRes = await fetch(`${BASE}/v1/loads`, { headers: { authorization: `Bearer ${valid}` } });
  check('validly-signed token authenticates', validRes.status < 400, `got ${validRes.status}`);

  // 4. Hardening headers present + X-Powered-By stripped.
  const h = (await fetch(`${BASE}/health`)).headers;
  check('X-Content-Type-Options: nosniff', h.get('x-content-type-options') === 'nosniff');
  check('X-Frame-Options: DENY', h.get('x-frame-options') === 'DENY');
  check('Content-Security-Policy present', (h.get('content-security-policy') ?? '').includes("default-src 'none'"));
  check('Strict-Transport-Security present', (h.get('strict-transport-security') ?? '').includes('max-age='));
  check('X-Powered-By stripped', !h.get('x-powered-by'));

  // 5. Rate limiter returns 429 past the max.
  let got429 = false;
  for (let i = 0; i < 40; i += 1) {
    const r = await fetch(`${BASE}/v1/loads`, { headers: { authorization: `Bearer ${valid}` } });
    if (r.status === 429) {
      got429 = true;
      break;
    }
  }
  check('rate limiter returns 429 past the window max', got429);

  teardown();
  console.log(`\nPASS=${pass} FAIL=${fail}`);
  if (fail === 0) {
    console.log('✅ security posture scan PASSED — the edge hardening holds over the wire.');
    process.exit(0);
  }
  console.error('❌ security posture scan FAILED — a control regressed.');
  process.exit(1);
}

main().catch((err) => {
  console.error('security-scan crashed', err);
  teardown();
  process.exit(1);
});
