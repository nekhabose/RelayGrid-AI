import { Body, Controller, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const FalloffBody = z.object({
  loadId: z.string().min(1),
  availabilityId: z.string().optional(),
  carrierId: z.string().optional(),
  reason: z.string().optional(),
});

/**
 * Re-cover automation HTTP surface (plan Phase 4, spec §27.3 carrier-falloff
 * workflow). Reporting a falloff releases the fallen truck, restarts matching,
 * and escalates to a human when no replacement capacity exists. Gated by
 * `recovery:manage`.
 */
@Controller('v1/recovery')
@UseGuards(AuthGuard, RbacGuard)
export class RecoveryController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post('falloff')
  @HttpCode(200)
  @RequirePermission('recovery:manage')
  async falloff(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(FalloffBody, body);
    return this.app.recoveryService.recover(req.ctx!, b);
  }
}
