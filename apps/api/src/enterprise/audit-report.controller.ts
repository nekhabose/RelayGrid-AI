import { Controller, Get, Inject, Query, Req, UseGuards } from '@nestjs/common';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';

/**
 * Advanced audit & compliance reporting surface (plan Phase 5, spec §8.6).
 * Read-only rollups and deterministic anomaly flags over the tenant's immutable
 * audit log — gated by `audit:report`.
 */
@Controller('v1/enterprise/audit')
@UseGuards(AuthGuard, RbacGuard)
export class AuditReportController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Get('report')
  @RequirePermission('audit:report')
  async report(
    @Req() req: AuthedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.app.auditReportService.report(req.ctx!, { window: { from, to } });
  }

  @Get('anomalies')
  @RequirePermission('audit:report')
  async anomalies(
    @Req() req: AuthedRequest,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.app.auditReportService.anomalies(req.ctx!, { window: { from, to } });
  }
}
