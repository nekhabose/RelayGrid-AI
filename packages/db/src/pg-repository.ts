import type { Pool } from 'pg';
import {
  TenantIsolationError,
  type Repository,
  type RequestContext,
  type TenantOwned,
} from '@relaygrid/contracts';
import { withTenantTransaction } from './client';

/**
 * Generic, tenant-scoped Postgres repository for append-only aggregates (G0.1) —
 * integration calls, tracking events, TMS links, and other records that are
 * inserted and read but never updated. Same document-store shape and RLS
 * isolation as {@link PgStore}, without the optimistic-locking `update` surface.
 * Behaviour mirrors InMemoryRepository so services and tests are backend-agnostic.
 */
export class PgRepository<T extends TenantOwned> implements Repository<T> {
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
        [entity.id, entity.tenantId, (entity as { version?: number }).version ?? 1, JSON.stringify(entity)],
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
}
