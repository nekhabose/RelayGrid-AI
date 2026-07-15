import type { Pool } from 'pg';
import type { AuditQuery, AuditRecord, AuditSink, RequestContext } from '@relaygrid/contracts';
import { withTenantTransaction } from './client';

/**
 * Durable, immutable audit sink (Phase G4 — spec §8.6). The gap audit found the
 * `audit_log` table had zero writers: every record lived only in the in-memory
 * `LoggingAuditSink`, so compliance reports were empty after a restart and there
 * was no queryable trail. `PgAuditSink` appends each record inside a
 * tenant-scoped transaction (RLS-isolated), and migration `0005_phase_g4.sql`
 * makes the row physically immutable (a reject trigger + REVOKE UPDATE/DELETE),
 * so the append-only guarantee holds at the database, not just by convention.
 */
export class PgAuditSink implements AuditSink {
  constructor(private readonly pool: Pool) {}

  async record(entry: AuditRecord): Promise<void> {
    const ctx = systemCtx(entry.tenantId, entry.correlationId);
    await withTenantTransaction(this.pool, ctx, async (client) => {
      await client.query(
        `INSERT INTO audit_log
           (id, tenant_id, correlation_id, actor_id, actor_type, action,
            resource_type, resource_id, outcome, reason, metadata, occurred_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (id) DO NOTHING`,
        [
          entry.id,
          entry.tenantId,
          entry.correlationId,
          entry.actorId,
          entry.actorType,
          entry.action,
          entry.resourceType,
          entry.resourceId,
          entry.outcome,
          entry.reason,
          JSON.stringify(entry.metadata ?? {}),
          entry.occurredAt,
        ],
      );
    });
  }
}

/**
 * Read side of the audit log. Serves the enterprise compliance-report surface
 * (`AuditReportService`) from the durable, immutable trail rather than the
 * in-process array — so reports are correct across restarts and replicas.
 */
export class PgAuditQuery implements AuditQuery {
  constructor(private readonly pool: Pool) {}

  async query(
    ctx: RequestContext,
    options: { from?: string; to?: string; limit?: number } = {},
  ): Promise<AuditRecord[]> {
    const limit = Math.min(options.limit ?? 10_000, 50_000);
    return withTenantTransaction(this.pool, ctx, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (options.from) {
        params.push(options.from);
        clauses.push(`occurred_at >= $${params.length}`);
      }
      if (options.to) {
        params.push(options.to);
        clauses.push(`occurred_at <= $${params.length}`);
      }
      params.push(limit);
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const { rows } = await client.query(
        `SELECT id, tenant_id, correlation_id, actor_id, actor_type, action,
                resource_type, resource_id, outcome, reason, metadata, occurred_at
           FROM audit_log ${where}
          ORDER BY occurred_at ASC
          LIMIT $${params.length}`,
        params,
      );
      return rows.map(rowToRecord);
    });
  }
}

function rowToRecord(row: Record<string, unknown>): AuditRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    correlationId: String(row.correlation_id),
    actorId: String(row.actor_id),
    actorType: row.actor_type as AuditRecord['actorType'],
    action: String(row.action),
    resourceType: String(row.resource_type),
    resourceId: row.resource_id === null ? null : String(row.resource_id),
    outcome: row.outcome as AuditRecord['outcome'],
    reason: row.reason === null ? null : String(row.reason),
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    occurredAt: new Date(row.occurred_at as string).toISOString(),
  };
}

function systemCtx(tenantId: string, correlationId: string): RequestContext {
  return { tenantId, userId: 'system', roles: [], correlationId, actorType: 'system' };
}
