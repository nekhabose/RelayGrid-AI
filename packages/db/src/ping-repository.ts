import type { Pool } from 'pg';
import { TenantIsolationError, type Repository, type RequestContext } from '@relaygrid/contracts';
import type { Ping } from '@relaygrid/domain';
import { withTenantTransaction } from './client';

/**
 * Postgres-backed, tenant-scoped repository for the reference aggregate. Reads
 * and writes go through `withTenantTransaction`, so RLS enforces isolation even
 * though this code also filters by tenant explicitly. Demonstrates the exact
 * pattern the Phase 1 Load/Carrier repositories follow.
 */
export class PgPingRepository implements Repository<Ping> {
  constructor(private readonly pool: Pool) {}

  async insert(ctx: RequestContext, entity: Ping): Promise<Ping> {
    if (entity.tenantId !== ctx.tenantId) {
      throw new TenantIsolationError('Refusing to write an entity for a different tenant');
    }
    return withTenantTransaction(this.pool, ctx, async (client) => {
      await client.query(
        `INSERT INTO pings (id, tenant_id, message, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [entity.id, entity.tenantId, entity.message, entity.createdBy, entity.createdAt],
      );
      return entity;
    });
  }

  async findById(ctx: RequestContext, id: string): Promise<Ping | null> {
    return withTenantTransaction(this.pool, ctx, async (client) => {
      const { rows } = await client.query(
        `SELECT id, tenant_id, message, created_by, created_at FROM pings WHERE id = $1`,
        [id],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        id: row.id,
        tenantId: row.tenant_id,
        message: row.message,
        createdBy: row.created_by,
        createdAt: new Date(row.created_at).toISOString(),
      };
    });
  }

  async list(ctx: RequestContext): Promise<Ping[]> {
    return withTenantTransaction(this.pool, ctx, async (client) => {
      const { rows } = await client.query(
        `SELECT id, tenant_id, message, created_by, created_at FROM pings ORDER BY created_at DESC`,
      );
      return rows.map((row) => ({
        id: row.id,
        tenantId: row.tenant_id,
        message: row.message,
        createdBy: row.created_by,
        createdAt: new Date(row.created_at).toISOString(),
      }));
    });
  }
}
