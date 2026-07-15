import { Pool, type PoolClient } from 'pg';
import type { RequestContext } from '@relaygrid/contracts';

/**
 * Postgres connection pool + a tenant-scoped transaction helper. Every
 * tenant-scoped statement runs inside a transaction that first sets the
 * `app.tenant_id` session variable; the RLS policies in the init migration read
 * that variable, so a query can only ever see its own tenant's rows even if the
 * application forgets to add a WHERE clause (spec §4.6).
 */
export function createPool(connectionString = process.env.DATABASE_URL): Pool {
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  return new Pool({ connectionString });
}

export async function withTenantTransaction<T>(
  pool: Pool,
  ctx: RequestContext,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // set_config(name, value, is_local=true) scopes the GUC to this transaction.
    await client.query('SELECT set_config($1, $2, true)', ['app.tenant_id', ctx.tenantId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
