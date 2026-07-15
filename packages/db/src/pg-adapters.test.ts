import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import {
  OptimisticLockError,
  TenantIsolationError,
  type RequestContext,
  type TenantOwned,
  type Versioned,
} from '@relaygrid/contracts';
import {
  DoubleBookingError,
  ReservationConflictError,
  type Booking,
  type Reservation,
} from '@relaygrid/domain';
import { PgStore } from './pg-store';
import { PgBookingStore } from './pg-booking-store';
import { withTenantTransaction } from './client';
import { runMigrations } from './migrate';

/**
 * Integration tests for the Phase G0 durable persistence layer (Workstream
 * G0.1), run against a real Postgres. They are the executable form of exit-gate
 * checks 1 (restart survival) and 3 (DB-layer RLS), plus the cross-cutting
 * requirement that the double-booking proof holds against real transactions.
 *
 * Gated on TEST_DATABASE_URL so the default `pnpm test` (no DB) stays green; CI
 * provisions a Postgres+PostGIS service and sets the variable.
 */
const DB_URL = process.env.TEST_DATABASE_URL;

interface Doc extends TenantOwned, Versioned {
  note: string;
}

function ctxFor(tenantId: string): RequestContext {
  return { tenantId, userId: 'tester', roles: [], correlationId: randomUUID(), actorType: 'user' };
}

/** Build a connection URL for the non-superuser app role from the admin URL. */
function appUrl(adminUrl: string, user: string, password: string): string {
  const u = new URL(adminUrl);
  u.username = user;
  u.password = password;
  return u.toString();
}

describe.skipIf(!DB_URL)('Phase G0 durable persistence (Postgres)', () => {
  // `admin` runs migrations & role setup as the (super)user in TEST_DATABASE_URL.
  // `pool` is the NON-superuser app connection the stores use — the only way RLS
  // is actually enforced (see migration 0003).
  let admin: Pool;
  let pool: Pool;
  const tenantA = randomUUID();
  const tenantB = randomUUID();

  beforeAll(async () => {
    admin = new Pool({ connectionString: DB_URL });
    await runMigrations(admin);
    // A least-privilege LOGIN role that is a member of relaygrid_app. Deployments
    // do this out-of-band with a real secret; the test provisions it inline.
    await admin.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relaygrid_test_app') THEN
          CREATE ROLE relaygrid_test_app LOGIN PASSWORD 'relaygrid_test'
            NOSUPERUSER NOBYPASSRLS IN ROLE relaygrid_app;
        END IF;
      END $$;`);
    pool = new Pool({ connectionString: appUrl(DB_URL!, 'relaygrid_test_app', 'relaygrid_test') });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await admin?.end();
  });

  it('survives a "restart": a row written through one pool is read through another', async () => {
    const ctx = ctxFor(tenantA);
    const store = new PgStore<Doc>(pool, 'loads');
    const id = randomUUID();
    await store.insert(ctx, { id, tenantId: tenantA, version: 1, note: 'cover load 42' });

    // A fresh pool models the process being killed and restarted.
    const pool2 = new Pool({ connectionString: DB_URL });
    try {
      const store2 = new PgStore<Doc>(pool2, 'loads');
      const found = await store2.findById(ctx, id);
      expect(found).not.toBeNull();
      expect(found?.note).toBe('cover load 42');
    } finally {
      await pool2.end();
    }
  });

  it('enforces tenant isolation at the DATABASE (RLS) layer, not just the app', async () => {
    const store = new PgStore<Doc>(pool, 'carriers');
    const id = randomUUID();
    await store.insert(ctxFor(tenantA), { id, tenantId: tenantA, version: 1, note: 'secret carrier' });

    // Tenant B lists carriers — the store issues an UNFILTERED `SELECT ... FROM
    // carriers` (no WHERE tenant_id). Only RLS keeps B from seeing A's row.
    const asB = await store.list(ctxFor(tenantB));
    expect(asB.find((d) => d.id === id)).toBeUndefined();

    // Prove it is the database, not the adapter: a raw unscoped query inside
    // tenant B's transaction still cannot see tenant A's row.
    const rawCount = await withTenantTransaction(pool, ctxFor(tenantB), async (client) => {
      const { rows } = await client.query('SELECT count(*)::int AS n FROM carriers WHERE id = $1', [id]);
      return rows[0].n as number;
    });
    expect(rawCount).toBe(0);

    // Tenant A still sees its own row.
    const asA = await store.findById(ctxFor(tenantA), id);
    expect(asA?.note).toBe('secret carrier');
  });

  it('enforces optimistic locking at the database', async () => {
    const ctx = ctxFor(tenantA);
    const store = new PgStore<Doc>(pool, 'loads');
    const id = randomUUID();
    await store.insert(ctx, { id, tenantId: tenantA, version: 1, note: 'v1' });

    await store.update(ctx, { id, tenantId: tenantA, version: 2, note: 'v2' }, 1);
    expect((await store.findById(ctx, id))?.note).toBe('v2');

    // A stale writer (still holding version 1) loses.
    await expect(
      store.update(ctx, { id, tenantId: tenantA, version: 2, note: 'stale' }, 1),
    ).rejects.toBeInstanceOf(OptimisticLockError);

    // Updating a row the tenant cannot see is a tenant-isolation failure.
    await expect(
      store.update(ctxFor(tenantB), { id, tenantId: tenantB, version: 2, note: 'x' }, 1),
    ).rejects.toBeInstanceOf(TenantIsolationError);
  });

  describe('double-booking guarantee (PgBookingStore)', () => {
    const store = () => new PgBookingStore(pool);

    function reservation(tenantId: string, availabilityId: string, loadId: string): Reservation {
      return {
        id: randomUUID(),
        tenantId,
        loadId,
        carrierId: randomUUID(),
        availabilityId,
        agreedRate: { cents: 150_000, currency: 'USD' },
        status: 'active',
        exclusive: true,
        createdAt: new Date(0).toISOString(),
        expiresAt: new Date(Date.parse('2030-01-01T00:00:00Z')).toISOString(),
      };
    }

    function bookingFrom(res: Reservation): Booking {
      return {
        id: randomUUID(),
        tenantId: res.tenantId,
        loadId: res.loadId,
        carrierId: res.carrierId,
        availabilityId: res.availabilityId,
        reservationId: res.id,
        agreedRate: res.agreedRate,
        rateConfirmationId: randomUUID(),
        confirmedAt: new Date(0).toISOString(),
      };
    }

    it('books a truck exactly once and rejects the second booking', async () => {
      const ctx = ctxFor(tenantA);
      const s = store();
      const availabilityId = randomUUID();
      const res = reservation(tenantA, availabilityId, randomUUID());
      await s.reserveExclusive(ctx, res);
      await s.confirmBooking(ctx, bookingFrom(res));

      // A second reservation on a booked truck is a double-booking.
      await expect(
        s.reserveExclusive(ctx, reservation(tenantA, availabilityId, randomUUID())),
      ).rejects.toBeInstanceOf(DoubleBookingError);
    });

    it('rejects a second active reservation on the same truck', async () => {
      const ctx = ctxFor(tenantA);
      const s = store();
      const availabilityId = randomUUID();
      await s.reserveExclusive(ctx, reservation(tenantA, availabilityId, randomUUID()));
      await expect(
        s.reserveExclusive(ctx, reservation(tenantA, availabilityId, randomUUID())),
      ).rejects.toBeInstanceOf(ReservationConflictError);
    });

    it('resolves concurrent confirms to one booking and one conflict', async () => {
      const ctx = ctxFor(tenantA);
      const s = store();
      const availabilityId = randomUUID();
      const loadA = randomUUID();
      const loadB = randomUUID();
      // Two independent reservations cannot both be active (partial unique index),
      // so model the race at confirm time: reserve once, then fire two confirms
      // for the same availability with distinct booking ids.
      const res = reservation(tenantA, availabilityId, loadA);
      await s.reserveExclusive(ctx, res);
      const b1 = bookingFrom(res);
      const b2 = { ...bookingFrom(res), loadId: loadB };
      const results = await Promise.allSettled([
        s.confirmBooking(ctx, b1),
        s.confirmBooking(ctx, b2),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const booked = await s.bookingForAvailability(ctx, availabilityId);
      expect(booked).not.toBeNull();
    });
  });
});
