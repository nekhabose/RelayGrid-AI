import type { AuditQuery, AuditRecord, AuditSink, RequestContext } from '@relaygrid/contracts';
import {
  buildComplianceReport,
  detectAuditAnomalies,
  type AnomalyThresholds,
  type AuditAnomaly,
  type ComplianceReport,
  type ReportWindow,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

/**
 * Read-only {@link AuditQuery} over an introspectable in-memory sink (the
 * `LoggingAuditSink.all()` array). This is the default when no durable backend is
 * wired, so dev/CI reports behave exactly as before Phase G4; the composition
 * root swaps in `PgAuditQuery` (durable, immutable trail) under Postgres.
 */
export class SinkAuditQuery implements AuditQuery {
  constructor(private readonly sink: AuditSink) {}

  async query(
    ctx: RequestContext,
    options: { from?: string; to?: string; limit?: number } = {},
  ): Promise<AuditRecord[]> {
    const all = (this.sink as { all?: () => readonly AuditRecord[] }).all?.() ?? [];
    return all.filter((r) => {
      if (r.tenantId !== ctx.tenantId) return false;
      if (options.from && r.occurredAt < options.from) return false;
      if (options.to && r.occurredAt > options.to) return false;
      return true;
    });
  }
}

/**
 * Advanced audit & compliance reporting (spec §8.6 / plan Phase 5). Read-only
 * aggregation over the tenant's immutable audit log — the enterprise auditor's
 * surface. Since Phase G4 the records come from an {@link AuditQuery} port
 * (durable `PgAuditQuery` in production, the in-memory sink bridge in dev), so a
 * compliance report reflects the full persisted trail rather than only records
 * generated since the last process restart. Reporting is itself a
 * `audit:report`-gated, audited action. Aggregation is fully deterministic (the
 * domain functions); the service only scopes records to the tenant and enforces
 * authorization.
 */
export class AuditReportService {
  constructor(
    private readonly deps: ServiceDeps,
    private readonly auditQuery: AuditQuery,
  ) {}

  async report(
    ctx: RequestContext,
    options: { window?: ReportWindow; topActors?: number } = {},
  ): Promise<ComplianceReport> {
    return withSpan('AuditReportService.report', async () => {
      authorize(ctx, 'audit:report', ctx.tenantId);
      const records = await this.auditQuery.query(ctx, {
        from: options.window?.from ?? undefined,
        to: options.window?.to ?? undefined,
      });
      const report = buildComplianceReport(records, options);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'audit.report_generated',
          aggregateId: ctx.tenantId,
          aggregateType: 'audit_report',
          payload: { total: report.total, denialRate: report.denialRate },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'audit.report',
        resourceType: 'audit_report',
        resourceId: ctx.tenantId,
        outcome: 'success',
        metadata: { total: report.total, window: options.window ?? {} },
      });
      return report;
    });
  }

  async anomalies(
    ctx: RequestContext,
    options: { window?: ReportWindow; thresholds?: Partial<AnomalyThresholds> } = {},
  ): Promise<AuditAnomaly[]> {
    authorize(ctx, 'audit:report', ctx.tenantId);
    const records = await this.auditQuery.query(ctx, {
      from: options.window?.from ?? undefined,
      to: options.window?.to ?? undefined,
    });
    return detectAuditAnomalies(records, options);
  }
}
