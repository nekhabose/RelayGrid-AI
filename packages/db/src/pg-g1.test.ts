import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { Clock, IdGenerator, RequestContext } from '@relaygrid/contracts';
import { InMemoryBroker, buildEnvelope } from '@relaygrid/events';
import { withTenantTransaction } from './client';
import { runMigrations } from './migrate';
import { PgIdempotencyStore } from './pg-idempotency-store';
import { PgOutbox, withOutboxTransaction } from './pg-outbox';
import { OutboxRelay } from './outbox-relay';

/**
 * Integration tests for the Phase G1 durable-execution & eventing layer
 * (Workstream G1.2), run against a real Postgres. They are the executable form of
 * exit-gate checks:
 *   #2 — a committed state change and its event are atomic; a crash before commit
 *        leaves NEITHER (no phantom event), a crash after commit leaves the outbox
 *        row to be relayed on recovery (no lost event);
 *   #3 — idempotency is enforced at the database; a replay does not re-execute.
 *
 * Gated on TEST_DATABASE_URL so the default `pnpm test` (no DB) stays green.
 */
const DB_URL = process.env.TEST_DATABASE_URL;

const ids: IdGenerator = { uuid: () => randomUUID() };
const clock: Clock = { now: () => new Date() };

function ctxFor(tenantId: string): RequestContext {
  return { tenantId, userId: 'tester', roles: [], correlationId: randomUUID(), actorType: 'user' };
}

function envFor(ctx: RequestContext, aggregateId: string) {
  return buildEnvelope(ids, clock, {
    ctx,
    type: 'load.created',
    aggregateId,
    aggregateType: 'load',
    payload: { note: 'g1' },
  });
}

function appUrl(adminUrl: string, user: string, password: string): string {
  const u = new URL(adminUrl);
  u.username = user;
  u.password = password;
  return u.toString();
}

describe.skipIf(!DB_URL)('Phase G1 durable execution & eventing (Postgres)', () => {
  let admin: Pool;
  let app: Pool; // non-superuser API role (member of relaygrid_app only)
  let relay: Pool; // relay role (member of relaygrid_app + relaygrid_relay)
  const tenantA = randomUUID();
  const tenantB = randomUUID();

  beforeAll(async () => {
    admin = new Pool({ connectionString: DB_URL });
    await runMigrations(admin);
    await admin.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relaygrid_g1_app') THEN
          CREATE ROLE relaygrid_g1_app LOGIN PASSWORD 'relaygrid_test'
            NOSUPERUSER NOBYPASSRLS IN ROLE relaygrid_app;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relaygrid_g1_relay') THEN
          CREATE ROLE relaygrid_g1_relay LOGIN PASSWORD 'relaygrid_test'
            NOSUPERUSER NOBYPASSRLS IN ROLE relaygrid_app, relaygrid_relay;
        END IF;
      END $$;`);
    app = new Pool({ connectionString: appUrl(DB_URL!, 'relaygrid_g1_app', 'relaygrid_test') });
    relay = new Pool({ connectionString: appUrl(DB_URL!, 'relaygrid_g1_relay', 'relaygrid_test') });
  }, 60_000);

  afterAll(async () => {
    await app?.end();
    await relay?.end();
    await admin?.end();
  });

  // ---- Idempotency (exit gate #3) -----------------------------------------
  describe('PgIdempotencyStore', () => {
    it('runs fn once per (tenant, key) and replays the stored result', async () => {
      const store = new PgIdempotencyStore(app);
      const key = randomUUID();
      let calls = 0;
      const run = () =>
        store.remember(tenantA, key, async () => {
          calls += 1;
          return { n: calls };
        });

      const first = await run();
      const second = await run();
      expect(calls).toBe(1);
      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.value).toEqual(first.value);
    });

    it('does not cache failures — a later retry re-runs', async () => {
      const store = new PgIdempotencyStore(app);
      const key = randomUUID();
      let attempts = 0;
      const run = () =>
        store.remember(tenantA, key, async () => {
          attempts += 1;
          if (attempts === 1) throw new Error('transient');
          return 'ok';
        });
      await expect(run()).rejects.toThrow('transient');
      const retry = await run();
      expect(retry.value).toBe('ok');
      expect(attempts).toBe(2);
    });

    it('isolates identical keys across tenants', async () => {
      const store = new PgIdempotencyStore(app);
      const key = randomUUID();
      let calls = 0;
      const a = await store.remember(tenantA, key, async () => {
        calls += 1;
        return 'a';
      });
      const b = await store.remember(tenantB, key, async () => {
        calls += 1;
        return 'b';
      });
      expect(calls).toBe(2);
      expect(a.value).toBe('a');
      expect(b.value).toBe('b');
    });
  });

  // ---- Transactional outbox atomicity (exit gate #2) ----------------------
  describe('transactional outbox', () => {
    const outbox = () => new PgOutbox(relay); // relay pool can read/count across tenants

    async function loadExists(ctx: RequestContext, id: string): Promise<boolean> {
      return withTenantTransaction(app, ctx, async (client) => {
        const { rows } = await client.query(`SELECT 1 FROM loads WHERE id = $1`, [id]);
        return rows.length > 0;
      });
    }

    async function outboxStatus(eventId: string): Promise<string | null> {
      const client = await relay.connect();
      try {
        const { rows } = await client.query(`SELECT status FROM outbox WHERE id = $1`, [eventId]);
        return rows[0] ? (rows[0].status as string) : null;
      } finally {
        client.release();
      }
    }

    it('commits the state change and its event atomically', async () => {
      const ctx = ctxFor(tenantA);
      const id = randomUUID();
      const env = envFor(ctx, id);
      await withOutboxTransaction(app, outbox(), ctx, async ({ client, stage }) => {
        await client.query(`INSERT INTO loads (id, tenant_id, version, data) VALUES ($1, $2, 1, $3)`, [
          id,
          tenantA,
          JSON.stringify({ id, tenantId: tenantA }),
        ]);
        await stage(env);
      });
      expect(await loadExists(ctx, id)).toBe(true);
      expect(await outboxStatus(env.id)).toBe('pending');
    });

    it('rolls BOTH back on a crash before commit — no phantom event', async () => {
      const ctx = ctxFor(tenantA);
      const id = randomUUID();
      const env = envFor(ctx, id);
      await expect(
        withOutboxTransaction(app, outbox(), ctx, async ({ client, stage }) => {
          await client.query(`INSERT INTO loads (id, tenant_id, version, data) VALUES ($1,$2,1,$3)`, [
            id,
            tenantA,
            JSON.stringify({ id, tenantId: tenantA }),
          ]);
          await stage(env);
          throw new Error('crash before commit');
        }),
      ).rejects.toThrow('crash before commit');
      expect(await loadExists(ctx, id)).toBe(false);
      expect(await outboxStatus(env.id)).toBeNull();
    });

    it('relays a committed event exactly once and survives a restart', async () => {
      const ctx = ctxFor(tenantA);
      const id = randomUUID();
      const env = envFor(ctx, id);
      await withOutboxTransaction(app, outbox(), ctx, async ({ client, stage }) => {
        await client.query(`INSERT INTO loads (id, tenant_id, version, data) VALUES ($1,$2,1,$3)`, [
          id,
          tenantA,
          JSON.stringify({ id, tenantId: tenantA }),
        ]);
        await stage(env);
      });

      // A fresh relay pool models the process restarting and picking up the row.
      const freshRelay = new Pool({
        connectionString: appUrl(DB_URL!, 'relaygrid_g1_relay', 'relaygrid_test'),
      });
      try {
        const broker = new InMemoryBroker();
        const runner = new OutboxRelay(new PgOutbox(freshRelay), broker, { backoffBaseMs: 0 });
        await runner.drain();
        expect(broker.all().filter((e) => e.id === env.id)).toHaveLength(1);
        expect(await outboxStatus(env.id)).toBe('sent');

        // A second drain does not re-deliver an already-sent row.
        const before = broker.all().length;
        await runner.drain();
        expect(broker.all().length).toBe(before);
      } finally {
        await freshRelay.end();
      }
    });

    it('retries a transient broker outage then dead-letters a poison event', async () => {
      // Clean slate: drain any rows left pending by earlier tests.
      const good = new InMemoryBroker();
      await new OutboxRelay(outbox(), good, { backoffBaseMs: 0 }).drain();

      const ctx = ctxFor(tenantB);
      const id = randomUUID();
      const env = envFor(ctx, id);
      await withOutboxTransaction(app, outbox(), ctx, async ({ client, stage }) => {
        await client.query(`INSERT INTO loads (id, tenant_id, version, data) VALUES ($1,$2,1,$3)`, [
          id,
          tenantB,
          JSON.stringify({ id, tenantId: tenantB }),
        ]);
        await stage(env);
      });

      const broker = new InMemoryBroker();
      broker.failNext(3); // fail every attempt up to maxAttempts
      const runner = new OutboxRelay(outbox(), broker, { backoffBaseMs: 0, maxAttempts: 3 });
      await runner.drain();

      expect(broker.deadLetters().some((d) => d.event.id === env.id)).toBe(true);
      expect(await outboxStatus(env.id)).toBe('dead');
    });

    it('keeps staged events invisible to other tenants and to non-relay roles', async () => {
      const ctx = ctxFor(tenantA);
      const id = randomUUID();
      const env = envFor(ctx, id);
      await withOutboxTransaction(app, outbox(), ctx, async ({ client, stage }) => {
        await client.query(`INSERT INTO loads (id, tenant_id, version, data) VALUES ($1,$2,1,$3)`, [
          id,
          tenantA,
          JSON.stringify({ id, tenantId: tenantA }),
        ]);
        await stage(env);
      });

      // Tenant B (app role) cannot see tenant A's staged event at the DB layer.
      const seenByB = await withTenantTransaction(app, ctxFor(tenantB), async (client) => {
        const { rows } = await client.query(`SELECT count(*)::int AS n FROM outbox WHERE id = $1`, [
          env.id,
        ]);
        return rows[0].n as number;
      });
      expect(seenByB).toBe(0);

      // The relay role sees it (cross-tenant outbox access is role-gated).
      const seenByRelay = await (async () => {
        const client = await relay.connect();
        try {
          const { rows } = await client.query(`SELECT count(*)::int AS n FROM outbox WHERE id = $1`, [
            env.id,
          ]);
          return rows[0].n as number;
        } finally {
          client.release();
        }
      })();
      expect(seenByRelay).toBe(1);
    });
  });
});
