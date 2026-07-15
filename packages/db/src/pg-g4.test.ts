import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { AuditRecord, RequestContext } from '@relaygrid/contracts';
import { withTenantTransaction } from './client';
import { runMigrations } from './migrate';
import { PgAuditQuery, PgAuditSink } from './pg-audit-sink';

/**
 * Integration tests for the Phase G4 immutable + queryable audit log (spec §8.6),
 * run against real Postgres. Executable form of the exit-gate checks:
 *   - a record written via PgAuditSink is read back via PgAuditQuery;
 *   - the row is physically immutable — UPDATE and DELETE are both rejected by the
 *     database (trigger), so "append-only" is a DB guarantee, not a convention;
 *   - tenant isolation holds at the DB layer (RLS) for the audit read path.
 *
 * Gated on TEST_DATABASE_URL so the default `pnpm test` (no DB) stays green.
 */
const DB_URL = process.env.TEST_DATABASE_URL;

function appUrl(adminUrl: string, user: string, password: string): string {
  const u = new URL(adminUrl);
  u.username = user;
  u.password = password;
  return u.toString();
}

function ctxFor(tenantId: string): RequestContext {
  return { tenantId, userId: 'auditor', roles: [], correlationId: randomUUID(), actorType: 'user' };
}

function recordFor(tenantId: string, action: string, occurredAt: string): AuditRecord {
  return {
    id: randomUUID(),
    tenantId,
    correlationId: randomUUID(),
    actorId: 'user-1',
    actorType: 'user',
    action,
    resourceType: 'load',
    resourceId: randomUUID(),
    outcome: 'success',
    reason: null,
    metadata: { via: 'g4-test' },
    occurredAt,
  };
}

describe.skipIf(!DB_URL)('Phase G4 immutable audit log (Postgres)', () => {
  let admin: Pool;
  let app: Pool; // non-superuser API role (member of relaygrid_app)
  const tenantA = randomUUID();
  const tenantB = randomUUID();

  beforeAll(async () => {
    admin = new Pool({ connectionString: DB_URL });
    await runMigrations(admin);
    await admin.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relaygrid_g4_app') THEN
          CREATE ROLE relaygrid_g4_app LOGIN PASSWORD 'relaygrid_test'
            NOSUPERUSER NOBYPASSRLS IN ROLE relaygrid_app;
        END IF;
      END $$;`);
    app = new Pool({ connectionString: appUrl(DB_URL!, 'relaygrid_g4_app', 'relaygrid_test') });
  }, 60_000);

  afterAll(async () => {
    await app?.end();
    await admin?.end();
  });

  it('appends via PgAuditSink and reads back via PgAuditQuery, ordered + window-filtered', async () => {
    const sink = new PgAuditSink(app);
    const query = new PgAuditQuery(app);
    await sink.record(recordFor(tenantA, 'load.create', '2026-07-01T00:00:00.000Z'));
    await sink.record(recordFor(tenantA, 'load.book', '2026-07-02T00:00:00.000Z'));
    await sink.record(recordFor(tenantA, 'load.deliver', '2026-07-03T00:00:00.000Z'));

    const all = await query.query(ctxFor(tenantA));
    expect(all.length).toBeGreaterThanOrEqual(3);
    // Ordered ascending by occurredAt.
    const mine = all.filter((r) => (r.metadata as { via?: string }).via === 'g4-test');
    expect(mine.map((r) => r.action)).toEqual(['load.create', 'load.book', 'load.deliver']);

    const windowed = await query.query(ctxFor(tenantA), {
      from: '2026-07-02T00:00:00.000Z',
      to: '2026-07-02T23:59:59.000Z',
    });
    expect(windowed.map((r) => r.action)).toEqual(['load.book']);
  });

  it('rejects UPDATE and DELETE at the database (append-only)', async () => {
    const sink = new PgAuditSink(app);
    const rec = recordFor(tenantA, 'load.mutate-test', '2026-07-04T00:00:00.000Z');
    await sink.record(rec);

    await expect(
      withTenantTransaction(app, ctxFor(tenantA), (client) =>
        client.query(`UPDATE audit_log SET outcome = 'denied' WHERE id = $1`, [rec.id]),
      ),
    ).rejects.toThrow();

    await expect(
      withTenantTransaction(app, ctxFor(tenantA), (client) =>
        client.query(`DELETE FROM audit_log WHERE id = $1`, [rec.id]),
      ),
    ).rejects.toThrow();

    // The row is still there and unchanged.
    const rows = await new PgAuditQuery(app).query(ctxFor(tenantA));
    const found = rows.find((r) => r.id === rec.id);
    expect(found?.outcome).toBe('success');
  });

  it('isolates the audit read path across tenants (RLS)', async () => {
    const sink = new PgAuditSink(app);
    await sink.record(recordFor(tenantB, 'tenant-b-only', '2026-07-05T00:00:00.000Z'));

    const aRows = await new PgAuditQuery(app).query(ctxFor(tenantA));
    expect(aRows.some((r) => r.tenantId === tenantB)).toBe(false);
  });
});
