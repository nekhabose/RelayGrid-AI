#!/usr/bin/env node
/**
 * Pilot-tenant backfill CLI (Phase G5 — data migration tooling). Imports a pilot
 * customer's historical carriers + loads into a RUNNING RelayGrid API through the guarded
 * `POST /v1/enterprise/launch/backfill` endpoint — validation, tenant isolation, and
 * idempotency are enforced by the API, so this tool is safe to re-run (rows replay instead
 * of double-creating).
 *
 * Usage:
 *   BASE_URL=https://api.relaygrid.example \
 *   BACKFILL_TOKEN=<jwt for a user with tenants:provision> \
 *   node scripts/tenant-backfill.mjs [dataset.json]
 *
 * The dataset file is `{ label, carriers?: [...], loads?: [...] }` in the service-input
 * shape (see docs/pilot-dataset.sample.json). With no file argument a small built-in
 * sample is used so the tool is demonstrable. Exits non-zero on an API error.
 */
import { readFile } from 'node:fs/promises';

const BASE = process.env.BASE_URL;
const TOKEN = process.env.BACKFILL_TOKEN;

if (!BASE || !TOKEN) {
  console.error('BASE_URL and BACKFILL_TOKEN (a JWT with tenants:provision) are required.');
  console.error('Example: BASE_URL=http://localhost:3000 BACKFILL_TOKEN=eyJ... node scripts/tenant-backfill.mjs data.json');
  process.exit(2);
}

const iso = (ms) => new Date(Date.now() + ms).toISOString();

const SAMPLE = {
  label: 'pilot-sample',
  carriers: [
    { idempotencyKey: 'pilot:carrier:acme', legalName: 'Acme Trucking', mcNumber: '111111', equipmentTypes: ['dry_van'], operatingStates: ['IL', 'TX'], preferred: true },
  ],
  loads: [
    {
      idempotencyKey: 'pilot:load:hist-1',
      reference: 'HIST-1',
      source: 'manual',
      equipment: 'dry_van',
      commodity: 'palletized freight',
      weightLbs: 38000,
      pickup: { kind: 'pickup', city: 'Chicago', state: 'IL', location: { lat: 41.85, lng: -87.65 }, windowStart: iso(24 * 3600e3), windowEnd: iso(36 * 3600e3) },
      delivery: { kind: 'delivery', city: 'Dallas', state: 'TX', location: { lat: 32.78, lng: -96.8 }, windowStart: iso(72 * 3600e3), windowEnd: iso(80 * 3600e3) },
      targetRate: { cents: 180000, currency: 'USD' },
      maxRate: { cents: 240000, currency: 'USD' },
    },
  ],
};

async function main() {
  const file = process.argv[2];
  const dataset = file ? JSON.parse(await readFile(file, 'utf8')) : SAMPLE;
  console.log(`Backfilling "${dataset.label}" → ${BASE} (${dataset.carriers?.length ?? 0} carriers, ${dataset.loads?.length ?? 0} loads)`);

  const res = await fetch(`${BASE}/v1/enterprise/launch/backfill`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(dataset),
  });
  const body = await res.text();
  if (!res.ok) {
    console.error(`backfill failed (${res.status}): ${body}`);
    process.exit(1);
  }
  const summary = JSON.parse(body);
  console.log('✅ backfill complete:');
  console.log(`   carriers: ${summary.carriersCreated} created, ${summary.carriersReplayed} replayed`);
  console.log(`   loads:    ${summary.loadsCreated} created, ${summary.loadsReplayed} replayed`);
  console.log(`   run id:   ${summary.id}`);
}

main().catch((err) => {
  console.error('tenant-backfill crashed', err);
  process.exit(1);
});
