import { Controller, Get, Inject, Req, UseGuards } from '@nestjs/common';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';

/**
 * AI production-telemetry surface (Phase G4 — spec §35.2, §37.2). Exposes live
 * model usage + USD cost by model and the §37.2 online-evaluation signals so
 * operators can watch model spend and quality on real traffic. `sla:read`-gated
 * (the enterprise ops read surface).
 */
@Controller('v1/enterprise/ai')
@UseGuards(AuthGuard, RbacGuard)
export class AiTelemetryController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Get('telemetry')
  @RequirePermission('sla:read')
  async telemetry(@Req() req: AuthedRequest) {
    return this.app.aiTelemetryService.snapshot(req.ctx!);
  }
}
