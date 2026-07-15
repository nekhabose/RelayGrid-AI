import type { AuditRecord, RequestContext } from '@relaygrid/contracts';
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
 * Advanced audit & compliance reporting (spec §8.6 / plan Phase 5). Read-only
 * aggregation over the tenant's immutable audit log — the enterprise auditor's
 * surface. Reporting is itself a `audit:report`-gated action and is audited, so
 * the act of pulling a compliance report is on the record too. Aggregation is
 * fully deterministic (the domain functions); the service only scopes records to
 * the tenant and enforces authorization.
 */
export class AuditReportService {
  constructor(private readonly deps: ServiceDeps) {}

  /** Records for the caller's tenant from the introspectable audit sink. */
  private recordsForTenant(ctx: RequestContext): AuditRecord[] {
    const sink = this.deps.audit as { all?: () => readonly AuditRecord[] };
    return (sink.all?.() ?? []).filter((r) => r.tenantId === ctx.tenantId);
  }

  async report(
    ctx: RequestContext,
    options: { window?: ReportWindow; topActors?: number } = {},
  ): Promise<ComplianceReport> {
    return withSpan('AuditReportService.report', async () => {
      authorize(ctx, 'audit:report', ctx.tenantId);
      const report = buildComplianceReport(this.recordsForTenant(ctx), options);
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
    return detectAuditAnomalies(this.recordsForTenant(ctx), options);
  }
}
