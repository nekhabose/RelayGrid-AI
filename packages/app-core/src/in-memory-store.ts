import {
  OptimisticLockError,
  TenantIsolationError,
  type MutableRepository,
  type RequestContext,
  type TenantOwned,
  type Versioned,
} from '@relaygrid/contracts';

/**
 * Tenant-scoped in-memory store with optimistic locking — the Phase 1 default
 * repository for versioned aggregates (loads, carriers, availability). It
 * enforces the same isolation invariant as Postgres RLS and the same
 * version-check semantics as `UPDATE ... WHERE version = $expected` (spec §18.4),
 * so a concurrent update loser fails fast with OptimisticLockError.
 */
export class InMemoryStore<T extends TenantOwned & Versioned> implements MutableRepository<T> {
  private readonly rows = new Map<string, T>();

  async insert(ctx: RequestContext, entity: T): Promise<T> {
    if (entity.tenantId !== ctx.tenantId) {
      throw new TenantIsolationError('Refusing to write an entity for a different tenant');
    }
    this.rows.set(entity.id, { ...entity });
    return entity;
  }

  async findById(ctx: RequestContext, id: string): Promise<T | null> {
    const row = this.rows.get(id);
    if (!row || row.tenantId !== ctx.tenantId) return null;
    return { ...row };
  }

  async list(ctx: RequestContext): Promise<T[]> {
    return [...this.rows.values()]
      .filter((row) => row.tenantId === ctx.tenantId)
      .map((row) => ({ ...row }));
  }

  async update(ctx: RequestContext, entity: T, expectedVersion: number): Promise<T> {
    const current = this.rows.get(entity.id);
    if (!current || current.tenantId !== ctx.tenantId) {
      throw new TenantIsolationError('Refusing to update an entity outside the tenant');
    }
    if (current.version !== expectedVersion) {
      throw new OptimisticLockError(
        `Expected version ${expectedVersion} but found ${current.version}`,
      );
    }
    this.rows.set(entity.id, { ...entity });
    return entity;
  }

  sizeAllTenants(): number {
    return this.rows.size;
  }
}
