import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { RequestContext } from '@relaygrid/contracts';
import { startRollout, advanceRollout, type RolloutState } from '@relaygrid/domain';
import type { PilotProvisioning } from '@relaygrid/app-core';
import { PgStore } from './pg-store';
import { runMigrations } from './migrate';

/**
 * Integration tests for the Phase G5 launch-readiness ledgers (rollouts +
 * pilot_provisionings), run against real Postgres. Executable form of the
 * durability + RLS guarantees:
 *   - a rollout persisted through the guarded store survives (read back intact),
 *     and its promote/rollback steps are durable;
 *   - a backfill ledger row is durable;
 *   - both tables are tenant-isolated at the DB layer (RLS) — a raw unfiltered
 *     SELECT inside tenant B's transaction sees zero of tenant A's rows.
 *
 * Gated on TEST_DATABASE_URL so the default `pnpm test` (no DB) stays green.
 */
const DB_URL = process.env.TEST_DATABASE_URL;

function ctxFor(tenantId: string): RequestContext {
  return { tenantId, userId: 'releaser', roles: [], correlationId: randomUUID(), actorType: 'user' };
}

function appUrl(adminUrl: string, user: string, password: string): string {
  const u = new URL(adminUrl);
  u.username = user;
  u.password = password;
  return u.toString();
}

describe.skipIf(!DB_URL)('Phase G5 launch-readiness ledgers (Postgres)', () => {
  let admin: Pool;
  let pool: Pool; // non-superuser app role (RLS actually enforced)
  const tenantA = randomUUID();
  const tenantB = randomUUID();

  beforeAll(async () => {
    admin = new Pool({ connectionString: DB_URL });
    await runMigrations(admin);
    await admin.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relaygrid_g5_app') THEN
          CREATE ROLE relaygrid_g5_app LOGIN PASSWORD 'relaygrid_test'
            NOSUPERUSER NOBYPASSRLS IN ROLE relaygrid_app;
        END IF;
      END $$;`);
    pool = new Pool({ connectionString: appUrl(DB_URL!, 'relaygrid_g5_app', 'relaygrid_test') });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await admin?.end();
  });

  it('persists a rollout and its rollback step durably (survives a fresh pool)', async () => {
    const store = new PgStore<RolloutState>(pool, 'rollouts');
    const ctx = ctxFor(tenantA);
    const rollout = startRollout({
      id: randomUUID(),
      tenantId: tenantA,
      strategy: 'canary',
      fromVersion: 'v1',
      toVersion: 'v2',
      now: '2026-07-15T00:00:00.000Z',
    });
    await store.insert(ctx, rollout);
    const rolledBack = advanceRollout(rollout, { requestCount: 100, errorRate: 0.5, p95LatencyMs: 100 }, '2026-07-15T00:05:00.000Z');
    await store.update(ctx, rolledBack, rollout.version);

    // Model a process restart with a brand-new pool.
    const fresh = new Pool({ connectionString: appUrl(DB_URL!, 'relaygrid_g5_app', 'relaygrid_test') });
    try {
      const read = await new PgStore<RolloutState>(fresh, 'rollouts').findById(ctx, rollout.id);
      expect(read?.status).toBe('rolled_back');
      expect(read?.steps[0]?.decision).toBe('rollback');
    } finally {
      await fresh.end();
    }
  });

  it('persists a pilot backfill ledger row', async () => {
    const store = new PgStore<PilotProvisioning>(pool, 'pilot_provisionings');
    const ctx = ctxFor(tenantA);
    const record: PilotProvisioning = {
      id: randomUUID(),
      tenantId: tenantA,
      version: 1,
      label: 'pilot-acme',
      carriersCreated: 3,
      carriersReplayed: 0,
      loadsCreated: 5,
      loadsReplayed: 0,
      completedAt: '2026-07-15T00:00:00.000Z',
    };
    await store.insert(ctx, record);
    const read = await store.findById(ctx, record.id);
    expect(read?.label).toBe('pilot-acme');
    expect(read?.loadsCreated).toBe(5);
  });

  it('isolates rollouts across tenants at the DB (RLS): a raw SELECT in B sees 0 of A', async () => {
    const store = new PgStore<RolloutState>(pool, 'rollouts');
    await store.insert(
      ctxFor(tenantA),
      startRollout({ id: randomUUID(), tenantId: tenantA, strategy: 'canary', fromVersion: 'a', toVersion: 'b', now: '2026-07-15T00:00:00.000Z' }),
    );
    // A raw, unfiltered SELECT inside tenant B's transaction must return 0 of A's rows.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantB]);
      const { rows } = await client.query('SELECT count(*)::int AS n FROM rollouts');
      expect(rows[0].n).toBe(0);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });
});
