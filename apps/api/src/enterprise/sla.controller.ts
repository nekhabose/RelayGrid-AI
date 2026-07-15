import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const SlaTargetBody = z.object({
  tier: z.string().min(1),
  uptimeObjective: z.number().gt(0).lt(1),
  latencyP95Ms: z.number().positive(),
  supportResponseMins: z.number().positive(),
});

const MeasurementBody = z.object({
  windowStart: z.string().min(1),
  windowEnd: z.string().min(1),
  uptimeObserved: z.number().min(0).max(1),
  latencyP95Ms: z.number().nonnegative(),
  supportResponseMins: z.number().nonnegative(),
});

const DrTargetSchema = z.object({
  rpoMinutes: z.number().nonnegative(),
  rtoMinutes: z.number().nonnegative(),
  minHealthyRegions: z.number().int().nonnegative(),
});

const DrBody = z.object({
  target: DrTargetSchema,
  observation: z.object({
    replicationLagMinutes: z.number().nonnegative(),
    measuredRtoMinutes: z.number().nonnegative(),
    healthyRegions: z.array(z.string()),
    lastDrillAgeDays: z.number().nonnegative(),
  }),
});

const DrDrillBody = z.object({
  replicationLagMinutes: z.number().nonnegative(),
  measuredRtoMinutes: z.number().nonnegative(),
  healthyRegions: z.array(z.string()).optional(),
  notes: z.string().optional(),
});

const DrPostureBody = z.object({ target: DrTargetSchema });

/**
 * Enterprise SLA & DR readiness surface (plan Phase 5, spec §33.1/§33.4). Define
 * the contracted SLA, evaluate a measurement window against it, and assess
 * multi-region DR readiness. Gated by `sla:read`.
 */
@Controller('v1/enterprise/sla')
@UseGuards(AuthGuard, RbacGuard)
export class SlaController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Put()
  @RequirePermission('sla:read')
  async define(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.slaService.defineTarget(req.ctx!, parse(SlaTargetBody, body));
  }

  @Get()
  @RequirePermission('sla:read')
  async get(@Req() req: AuthedRequest) {
    return this.app.slaService.getTarget(req.ctx!);
  }

  @Post('evaluation')
  @HttpCode(200)
  @RequirePermission('sla:read')
  async evaluate(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.slaService.evaluate(req.ctx!, parse(MeasurementBody, body));
  }

  @Post('dr-readiness')
  @HttpCode(200)
  @RequirePermission('sla:read')
  async drReadiness(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.slaService.drReadiness(req.ctx!, parse(DrBody, body));
  }

  /** Record a measured game-day DR drill (Phase G4, spec §33.4). */
  @Post('dr-drill')
  @RequirePermission('sla:read')
  async recordDrill(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.drService.recordDrill(req.ctx!, parse(DrDrillBody, body));
  }

  @Get('dr-drills')
  @RequirePermission('sla:read')
  async listDrills(@Req() req: AuthedRequest) {
    return this.app.drService.listDrills(req.ctx!);
  }

  /** Assess DR readiness from the latest measured drill (Phase G4, spec §33.4). */
  @Post('dr-posture')
  @HttpCode(200)
  @RequirePermission('sla:read')
  async posture(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.drService.posture(req.ctx!, parse(DrPostureBody, body).target);
  }
}
