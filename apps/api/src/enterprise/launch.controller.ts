import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const StageSchema = z.object({ name: z.string().min(1), trafficPercent: z.number().min(0).max(100) });

const StartRolloutBody = z.object({
  strategy: z.enum(['canary', 'blue_green']),
  fromVersion: z.string().min(1),
  toVersion: z.string().min(1),
  gate: z
    .object({
      maxErrorRate: z.number().min(0).max(1).optional(),
      maxP95LatencyMs: z.number().positive().optional(),
      minRequests: z.number().int().nonnegative().optional(),
    })
    .optional(),
  stages: z.array(StageSchema).optional(),
});

const StepBody = z.object({
  requestCount: z.number().int().nonnegative(),
  errorRate: z.number().min(0).max(1),
  p95LatencyMs: z.number().nonnegative(),
});

const CarrierBackfillSchema = z.object({}).passthrough();
const LoadBackfillSchema = z.object({}).passthrough();

const BackfillBody = z.object({
  label: z.string().min(1),
  carriers: z.array(CarrierBackfillSchema).optional(),
  loads: z.array(LoadBackfillSchema).optional(),
});

/**
 * Launch readiness surface (Phase G5 — production cutover). Three concerns:
 *   - progressive delivery (`deploy:manage`) — start a canary/blue-green rollout and
 *     feed it observed health samples; the domain decides promote / hold / rollback;
 *   - pilot-tenant backfill (`tenants:provision`) — import a pilot customer's historical
 *     carriers/loads through the guarded services, idempotently;
 *   - the go/no-go (`launch:read`) — the deterministic launch-gate decision.
 */
@Controller('v1/enterprise/launch')
@UseGuards(AuthGuard, RbacGuard)
export class LaunchController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  // --- Launch readiness go/no-go ------------------------------------------
  @Get('readiness')
  @RequirePermission('launch:read')
  async readiness(@Req() req: AuthedRequest) {
    return this.app.launchReadinessService.assess(req.ctx!);
  }

  // --- Progressive delivery ------------------------------------------------
  @Post('rollouts')
  @RequirePermission('deploy:manage')
  async startRollout(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.releaseService.start(req.ctx!, parse(StartRolloutBody, body));
  }

  @Get('rollouts')
  @RequirePermission('deploy:manage')
  async listRollouts(@Req() req: AuthedRequest) {
    return this.app.releaseService.list(req.ctx!);
  }

  @Get('rollouts/:id')
  @RequirePermission('deploy:manage')
  async getRollout(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.app.releaseService.get(req.ctx!, id);
  }

  @Post('rollouts/:id/steps')
  @HttpCode(200)
  @RequirePermission('deploy:manage')
  async recordStep(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.app.releaseService.recordStep(req.ctx!, id, parse(StepBody, body));
  }

  // --- Pilot-tenant backfill ----------------------------------------------
  @Post('backfill')
  @RequirePermission('tenants:provision')
  async backfill(@Req() req: AuthedRequest, @Body() body: unknown) {
    const parsed = parse(BackfillBody, body);
    return this.app.provisioningService.backfill(req.ctx!, {
      label: parsed.label,
      carriers: parsed.carriers as never,
      loads: parsed.loads as never,
    });
  }

  @Get('backfill')
  @RequirePermission('tenants:provision')
  async listBackfills(@Req() req: AuthedRequest) {
    return this.app.provisioningService.list(req.ctx!);
  }
}
