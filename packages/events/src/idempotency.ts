import type { IdempotencyStore } from '@relaygrid/contracts';

/**
 * In-memory idempotency store (spec §18.4, §26.5). Guarantees `fn` runs at most
 * once per (tenant, key). Concurrent calls with the same key await the same
 * in-flight promise, so a retried booking/command never double-executes its side
 * effects. The Postgres-backed store uses a unique constraint on
 * (tenant_id, idempotency_key) for the same guarantee across processes.
 */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly entries = new Map<string, Promise<unknown>>();

  async remember<T>(
    tenantId: string,
    key: string,
    fn: () => Promise<T>,
  ): Promise<{ value: T; replayed: boolean }> {
    const composite = `${tenantId}::${key}`;
    const existing = this.entries.get(composite);
    if (existing) {
      return { value: (await existing) as T, replayed: true };
    }
    const promise = fn();
    this.entries.set(composite, promise);
    try {
      const value = await promise;
      return { value, replayed: false };
    } catch (err) {
      // Do not cache failures — allow a genuine retry after a transient error.
      this.entries.delete(composite);
      throw err;
    }
  }
}
