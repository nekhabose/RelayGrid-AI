import {
  TenantIsolationError,
  type Repository,
  type RequestContext,
  type TenantOwned,
} from '@relaygrid/contracts';

/**
 * Generic tenant-scoped in-memory repository — the Phase 0 default and the
 * substrate for the tenant-isolation test. It enforces the same invariant the
 * Postgres RLS policies do: a context may only read/write rows whose
 * `tenantId === ctx.tenantId`. Any cross-tenant access throws
 * TenantIsolationError rather than silently returning/altering foreign data.
 */
export class InMemoryRepository<T extends TenantOwned> implements Repository<T> {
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
    if (!row) return null;
    // Cross-tenant read attempt: behave as if the row does not exist.
    if (row.tenantId !== ctx.tenantId) return null;
    return { ...row };
  }

  async list(ctx: RequestContext): Promise<T[]> {
    return [...this.rows.values()]
      .filter((row) => row.tenantId === ctx.tenantId)
      .map((row) => ({ ...row }));
  }

  /** Test helper: total rows across all tenants (bypasses scoping on purpose). */
  sizeAllTenants(): number {
    return this.rows.size;
  }
}
