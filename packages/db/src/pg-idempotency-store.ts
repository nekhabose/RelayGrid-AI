import type { Pool } from 'pg';
import { ConflictError, type IdempotencyStore, type RequestContext } from '@relaygrid/contracts';
import { withTenantTransaction } from './client';

/** A completed result is stored wrapped so a JSON `null` value is distinguishable
 *  from an unclaimed/in-flight row (SQL NULL result_json). */
interface Wrapped {
  v: unknown;
}

/**
 * Durable, Postgres-backed idempotency store (spec §18.4, §26.5) — the
 * cross-process analogue of {@link InMemoryIdempotencyStore}. The guarantee rests
 * on the `idempotency_keys` PRIMARY KEY `(tenant_id, key)`: a claim is an
 * `INSERT ... ON CONFLICT DO NOTHING`, so at most one caller — across any number
 * of API replicas — ever runs `fn`. Every statement runs through
 * `withTenantTransaction`, so RLS scopes the key space to the caller's tenant and
 * identical keys never collide across tenants (spec §4.6).
 *
 * Semantics match the in-memory store exactly:
 *   - the first caller runs `fn` once and stores its result;
 *   - a later caller with the same key replays the stored result WITHOUT
 *     re-executing `fn` (no duplicated events/workflows/bookings);
 *   - a `fn` that throws is NOT cached — the claim row is removed so a genuine
 *     retry after a transient error re-runs;
 *   - a concurrent caller that loses the claim while `fn` is still in flight
 *     polls briefly for the result, then surfaces a retryable ConflictError
 *     rather than double-executing.
 */
export class PgIdempotencyStore implements IdempotencyStore {
  constructor(
    private readonly pool: Pool,
    private readonly options: { pollIntervalMs?: number; maxPolls?: number } = {},
  ) {}

  async remember<T>(
    tenantId: string,
    key: string,
    fn: () => Promise<T>,
  ): Promise<{ value: T; replayed: boolean }> {
    const ctx = this.systemCtx(tenantId);

    // 1. Claim the key. ON CONFLICT DO NOTHING → rowCount 1 means we own it.
    const claimed = await withTenantTransaction(this.pool, ctx, async (client) => {
      const { rowCount } = await client.query(
        `INSERT INTO idempotency_keys (tenant_id, key) VALUES ($1, $2)
         ON CONFLICT (tenant_id, key) DO NOTHING`,
        [tenantId, key],
      );
      return rowCount === 1;
    });

    if (claimed) {
      // 2. We own the key: run fn exactly once, then persist its result.
      let value: T;
      try {
        value = await fn();
      } catch (err) {
        // Do not cache failures — release the claim so a retry can re-run.
        await withTenantTransaction(this.pool, ctx, async (client) => {
          await client.query(`DELETE FROM idempotency_keys WHERE tenant_id = $1 AND key = $2`, [
            tenantId,
            key,
          ]);
        }).catch(() => undefined);
        throw err;
      }
      await withTenantTransaction(this.pool, ctx, async (client) => {
        await client.query(
          `UPDATE idempotency_keys SET result_json = $3 WHERE tenant_id = $1 AND key = $2`,
          [tenantId, key, JSON.stringify({ v: value } satisfies Wrapped)],
        );
      });
      return { value, replayed: false };
    }

    // 3. Lost the claim: the key already exists. Fetch the stored result, polling
    //    briefly if the winning caller has not finished writing it yet.
    const pollInterval = this.options.pollIntervalMs ?? 25;
    const maxPolls = this.options.maxPolls ?? 200; // ~5s worst case
    for (let i = 0; i < maxPolls; i += 1) {
      const row = await withTenantTransaction(this.pool, ctx, async (client) => {
        const { rows } = await client.query(
          `SELECT result_json FROM idempotency_keys WHERE tenant_id = $1 AND key = $2`,
          [tenantId, key],
        );
        return rows[0] as { result_json: Wrapped | null } | undefined;
      });
      // The claim may have been rolled back (fn failed) between our INSERT
      // conflict and this SELECT — treat a vanished row as "re-run now".
      if (!row) return this.remember(tenantId, key, fn);
      if (row.result_json != null) {
        return { value: (row.result_json as Wrapped).v as T, replayed: true };
      }
      await this.sleep(pollInterval);
    }
    throw new ConflictError(
      `idempotent operation for key "${key}" is still in progress; retry`,
    );
  }

  private systemCtx(tenantId: string): RequestContext {
    return {
      tenantId,
      userId: 'system',
      roles: [],
      correlationId: `idempotency-${tenantId}`,
      actorType: 'system',
    };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
