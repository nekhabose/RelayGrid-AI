import type { Pool } from 'pg';
import {
  OptimisticLockError,
  TenantIsolationError,
  type MutableRepository,
  type RequestContext,
  type TenantOwned,
  type Versioned,
} from '@relaygrid/contracts';
import { withTenantTransaction } from './client';

/**
 * Generic, tenant-scoped Postgres store for versioned aggregates (G0.1).
 *
 * Every business aggregate is persisted with the same document-store shape —
 * `(id, tenant_id, version, data jsonb, created_at, updated_at)` — with
 * `tenant_id` and `version` promoted to real columns so that:
 *
 *   - row-level security (see migrations/0002_phase_g0.sql) isolates tenants at
 *     the database layer via `withTenantTransaction`, exactly like PgPingRepository;
 *   - optimistic locking is enforced by `UPDATE ... WHERE id = $ AND version = $`,
 *     the durable analogue of InMemoryStore's version check (spec §18.4).
 *
 * The aggregate body itself lives in `data` as JSONB, so a single adapter serves
 * ~25 aggregates without hand-written column mapping per type. Behaviour is
 * intentionally identical to InMemoryStore so every existing service and test
 * holds unchanged against real Postgres.
 */
export class PgStore<T extends TenantOwned & Versioned> implements MutableRepository<T> {
  constructor(
    private readonly pool: Pool,
    private readonly table: string,
  ) {}

  async insert(ctx: RequestContext, entity: T): Promise<T> {
    if (entity.tenantId !== ctx.tenantId) {
      throw new TenantIsolationError('Refusing to write an entity for a different tenant');
    }
    return withTenantTransaction(this.pool, ctx, async (client) => {
      await client.query(
        `INSERT INTO ${this.table} (id, tenant_id, version, data)
         VALUES ($1, $2, $3, $4)`,
        [entity.id, entity.tenantId, entity.version ?? 1, JSON.stringify(entity)],
      );
      return entity;
    });
  }

  async findById(ctx: RequestContext, id: string): Promise<T | null> {
    return withTenantTransaction(this.pool, ctx, async (client) => {
      const { rows } = await client.query(`SELECT data FROM ${this.table} WHERE id = $1`, [id]);
      return rows[0] ? (rows[0].data as T) : null;
    });
  }

  async list(ctx: RequestContext): Promise<T[]> {
    return withTenantTransaction(this.pool, ctx, async (client) => {
      const { rows } = await client.query(
        `SELECT data FROM ${this.table} ORDER BY created_at ASC`,
      );
      return rows.map((row) => row.data as T);
    });
  }

  async update(ctx: RequestContext, entity: T, expectedVersion: number): Promise<T> {
    if (entity.tenantId !== ctx.tenantId) {
      throw new TenantIsolationError('Refusing to update an entity outside the tenant');
    }
    return withTenantTransaction(this.pool, ctx, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE ${this.table}
            SET data = $3, version = $4, updated_at = now()
          WHERE id = $1 AND version = $2`,
        [entity.id, expectedVersion, JSON.stringify(entity), entity.version],
      );
      if (rowCount === 0) {
        // Distinguish "not visible / wrong tenant" from a stale version so the
        // error contract matches InMemoryStore exactly (spec §18.4).
        const { rows } = await client.query(
          `SELECT version FROM ${this.table} WHERE id = $1`,
          [entity.id],
        );
        if (!rows[0]) {
          throw new TenantIsolationError('Refusing to update an entity outside the tenant');
        }
        throw new OptimisticLockError(
          `Expected version ${expectedVersion} but found ${rows[0].version}`,
        );
      }
      return entity;
    });
  }
}
